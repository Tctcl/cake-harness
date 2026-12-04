import { ThemePicker } from './theme-picker.tsx'

/**
 * The theme card: light, dark or follow the system, stored in this browser and applied before the first paint. Nothing
 * here is the server's to keep, which is the whole difference between Appearance and Application.
 */
export function AppearanceSection() {
  return (
    <div className="flex max-w-prose flex-col gap-3 text-sm">
      <div className="flex items-center justify-between gap-4 rounded-md border p-4">
        <div className="flex flex-col gap-1">
          <span className="font-medium">Theme</span>
          <span className="text-muted-foreground">
            Light, dark or follow the system. Stored in this browser, applied before the first paint.
          </span>
        </div>
        <ThemePicker />
      </div>
    </div>
  )
}
