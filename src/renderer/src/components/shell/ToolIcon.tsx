import {
  FileImage,
  Film,
  ScanLine,
  Image as ImageIcon,
  Layers,
  Music,
  Terminal,
  Wrench,
  type LucideProps
} from 'lucide-react'

const ICON_MAP: Record<string, React.ComponentType<LucideProps>> = {
  image: ImageIcon,
  film: Film,
  scan: ScanLine,
  'file-image': FileImage,
  music: Music,
  terminal: Terminal,
  layers: Layers
}

export function ToolIcon({ name, ...props }: { name: string } & LucideProps) {
  const Icon = ICON_MAP[name] ?? Wrench
  return <Icon {...props} />
}
