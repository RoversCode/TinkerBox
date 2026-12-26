"""Developer-only conversion from the official NanoVSR v1.0 release.

See docs/super-resolution.md. The shipped application never invokes Python.
"""
import argparse
from hashlib import sha256
from pathlib import Path
import sys

import onnx
import torch
from torch.nn import functional as F

CHECKPOINTS = {
    "644k": "515eec20ff589986fc0e0da18b363962b931008ebd848d0c8fb7e256ce200cf7",
    "1.7m": "7ad025843f13d2835f612200d1604d8141035bb7279f96a8b604eece3205c0a2",
    "5.4m": "42a53e1dc9b928947ea9cea85d7dd6f7bd82b325e92374dc1946d2cbcadf31bc",
}


class Window(torch.nn.Module):
    """Evaluate a seven-frame context, emitting only its three centre frames."""

    def __init__(self, net, byte_output):
        super().__init__()
        self.net = net
        self.byte_output = byte_output

    @staticmethod
    def propagate(layers, features):
        state = 0
        states = []
        for feature in features:
            state = layers(state + feature)
            states.append(state)
        return states[2:]

    def forward(self, rgb):
        frames = rgb.permute(0, 3, 1, 2).float().div(255)
        features = self.net.feat_extract(frames).split(1, 0)
        forward = self.propagate(self.net.forward_net, features[:-2])
        backward = self.propagate(self.net.backward_net, features[:1:-1])
        residuals = []
        for left, right in zip(forward, reversed(backward)):
            fused = self.net.fusion(torch.cat((left, right), 1))
            upscaled = self.net.upsample2(self.net.upsample1(fused))
            residuals.append(self.net.conv_last(upscaled))
        base = F.interpolate(frames[2:-2], scale_factor=4, mode="bilinear", align_corners=False)
        output = (base + torch.cat(residuals, 0)).clamp(0, 1).mul(255)
        if self.byte_output:
            output = output.round().to(torch.uint8)
        return output.permute(0, 2, 3, 1)


@torch.inference_mode()
def export(model, name, out, include_coreml):
    model.eval()
    model.switch_to_deploy()
    model.eval()
    window = Window(model, True).eval()
    example = torch.randint(0, 256, (7, 32, 48, 3), dtype=torch.uint8)
    full = model(example.permute(0, 3, 1, 2).float().div(255).unsqueeze(0))
    ref = full[0, 2:-2].clamp(0, 1).mul(255).round().permute(0, 2, 3, 1)
    torch.testing.assert_close(window(example).float(), ref, atol=1, rtol=0)

    dest = out / "upscale" / (name + ".onnx")
    dest.parent.mkdir(parents=True, exist_ok=True)
    torch.onnx.export(
        window, example, str(dest), opset_version=18, dynamo=False,
        input_names=["frames"], output_names=["out"],
        dynamic_axes={"frames": {1: "h", 2: "w"}, "out": {1: "hout", 2: "wout"}},
    )
    onnx.checker.check_model(str(dest))
    if not include_coreml:
        return

    import numpy as np
    import coremltools as ct
    sample = torch.rand(7, 256, 256, 3) * 255
    trace = getattr(torch.jit, "trace", None) or torch.jit._trace.trace
    traced = trace(Window(model, False).eval(), sample, check_trace=False)
    core = ct.convert(
        traced, convert_to="mlprogram", minimum_deployment_target=ct.target.macOS14,
        inputs=[ct.TensorType(name="frames", shape=sample.shape, dtype=np.float16)],
        outputs=[ct.TensorType(name="output", dtype=np.float16)],
        compute_precision=ct.precision.FLOAT16,
    )
    (out / "coreml").mkdir(parents=True, exist_ok=True)
    core.save(str(out / "coreml" / (name + ".mlpackage")))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repository", type=Path, help="Trusted upstream NanoVSR checkout")
    parser.add_argument("checkpoints", type=Path, help="Directory with the selected v1.0 weights")
    parser.add_argument("--only", choices=CHECKPOINTS, help="Convert a single model")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--coreml", action="store_true")
    args = parser.parse_args()
    sys.path.insert(0, str(args.repository / "models"))
    from nanovsr import NanoVSR

    torch.manual_seed(123)
    for size, expected in CHECKPOINTS.items():
        if args.only and size != args.only:
            continue
        path = args.checkpoints / ("nanovsr_" + size + ".pth")
        if sha256(path.read_bytes()).hexdigest() != expected:
            raise ValueError("Unexpected checkpoint SHA-256: " + str(path))
        data = torch.load(path, map_location="cpu", weights_only=True)
        weights = next((data[k] for k in ["params_ema", "params", "model_state_dict"] if k in data), data)
        channels = weights["feat_extract.rbr_dense.0.weight"].shape[0]
        blocks = max(int(k.split(".")[1]) for k in weights if k.startswith("forward_net.")) + 1
        model = NanoVSR(num_feat=channels, num_blocks=blocks)
        model.load_state_dict(weights, strict=True)
        export(model, "nanovsr-" + size, args.output, args.coreml)


if __name__ == "__main__":
    main()
