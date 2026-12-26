// Runs only in the per-video subprocess. The Node-API ABI works in both Node and Electron.
#import <CoreML/CoreML.h>
#include <node_api.h>
#include <algorithm>
#include <cmath>
#include <string>

static MLModel *model;
static MLMultiArray *input;

static napi_value fail(napi_env env, const char *message) {
  napi_throw_error(env, nullptr, message);
  return nullptr;
}

static napi_value load(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    size_t argc = 1, length = 0;
    napi_value arg;
    napi_get_cb_info(env, info, &argc, &arg, nullptr, nullptr);
    if (argc != 1 || napi_get_value_string_utf8(env, arg, nullptr, 0, &length) != napi_ok)
      return fail(env, "Missing Core ML path");
    std::string path(length, '\0');
    napi_get_value_string_utf8(env, arg, path.data(), path.size() + 1, &length);
    NSURL *url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:path.c_str()]];
    NSError *error = nil;
    model = [MLModel modelWithContentsOfURL:url configuration:[MLModelConfiguration new] error:&error];
    if (!model) return fail(env, error.localizedDescription.UTF8String);
    input = [[MLMultiArray alloc] initWithShape:@[@7, @256, @256, @3]
                                      dataType:MLMultiArrayDataTypeFloat16 error:&error];
    if (!input) return fail(env, error.localizedDescription.UTF8String);
    return arg;
  }
}

static napi_value predict(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    size_t argc = 3, length = 0;
    napi_value args[3], result;
    void *bytes;
    int32_t w, h;
    napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
    if (!model || !input || argc != 3 ||
        napi_get_buffer_info(env, args[0], &bytes, &length) != napi_ok ||
        napi_get_value_int32(env, args[1], &w) != napi_ok ||
        napi_get_value_int32(env, args[2], &h) != napi_ok ||
        w < 1 || h < 1 || w > 256 || h > 256 || length != 7 * w * h * 3)
      return fail(env, "Invalid NanoVSR tile");

    // Edge extension keeps small inputs at native pixel size on the fixed-size accelerator.
    __block bool valid = false;
    [input getMutableBytesWithHandler:^(void *dst, NSInteger size, NSArray<NSNumber *> *strides) {
      if (size < 7 * 256 * 256 * 3 * 2 || ![strides isEqualToArray:@[@196608, @768, @3, @1]]) return;
      for (int t = 0; t < 7; t++) {
        for (int y = 0; y < 256; y++) {
          auto src = (const uint8_t *)bytes + (t * h + std::min(y, h - 1)) * w * 3;
          auto row = (__fp16 *)dst + (t * 256 + y) * 768;
          for (int x = 0; x < w * 3; x++) row[x] = src[x];
          for (int x = w * 3; x < 768; x++) row[x] = row[x - 3];
        }
      }
      valid = true;
    }];
    if (!valid) return fail(env, "Unsupported Core ML input layout");

    NSError *error = nil;
    auto features = [[MLDictionaryFeatureProvider alloc] initWithDictionary:@{@"frames":input} error:&error];
    if (!features) return fail(env, error.localizedDescription.UTF8String);
    id<MLFeatureProvider> predicted = [model predictionFromFeatures:features error:&error];
    if (!predicted) return fail(env, error.localizedDescription.UTF8String);
    MLMultiArray *out = [predicted featureValueForName:@"output"].multiArrayValue;
    if (out.dataType != MLMultiArrayDataTypeFloat16 || ![out.shape isEqualToArray:@[@3, @1024, @1024, @3]])
      return fail(env, "Invalid Core ML output shape");

    void *pixels;
    if (napi_create_buffer(env, 3 * (w * 4) * (h * 4) * 3, &pixels, &result) != napi_ok)
      return fail(env, "Cannot allocate NanoVSR result");
    valid = false;
    [out getBytesWithHandler:^(const void *src, NSInteger size) {
      // The Neural Engine pads each RGB pixel to 32 channels on some chips.
      auto strides = out.strides;
      const NSInteger tStep = strides[0].integerValue, yStep = strides[1].integerValue;
      const NSInteger xStep = strides[2].integerValue, cStep = strides[3].integerValue;
      if (tStep < 1 || yStep < 1 || xStep < 1 || cStep < 1 ||
          2 * tStep + 1023 * yStep + 1023 * xStep + 2 * cStep >= size / 2) return;
      for (int t = 0; t < 3; t++) {
        for (int y = 0; y < h * 4; y++) {
          auto row = (const __fp16 *)src + t * tStep + y * yStep;
          auto dest = (uint8_t *)pixels + (t * h * 4 + y) * w * 12;
          for (int x = 0; x < w * 4; x++) {
            for (int c = 0; c < 3; c++) {
              float value = std::fmin(255.f, std::fmax(0.f, (float)row[x * xStep + c * cStep]));
              dest[x * 3 + c] = (uint8_t)(value + 0.5f);
            }
          }
        }
      }
      valid = true;
    }];
    if (!valid) return fail(env, "Unsupported Core ML output layout");
    return result;
  }
}

NAPI_MODULE_INIT() {
  napi_property_descriptor api[] = {
    {"load", nullptr, load, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"predict", nullptr, predict, nullptr, nullptr, nullptr, napi_default, nullptr}
  };
  napi_define_properties(env, exports, 2, api);
  return exports;
}
