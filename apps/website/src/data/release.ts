/** Change this after a new desktop release is on GitHub. */
export const release = {
  tag: 'v0.1.0-alpha.2',
  label: 'alpha 2',
  downloads: [
    {
      system: 'Windows',
      note: 'Windows 10 and 11. Installs Cake and adds it to the Start menu.',
      file: 'Cake.Setup.0.1.0.exe',
      size: '151 MB',
    },
    {
      system: 'macOS',
      note: 'Only for Macs with an Apple chip (M1 or newer).',
      file: 'Cake-0.1.0-arm64.dmg',
      size: '157 MB',
    },
    {
      system: 'Linux',
      note: 'An AppImage for 64-bit PCs. Make it executable, then start it.',
      file: 'Cake-0.1.0.AppImage',
      size: '163 MB',
    },
  ],
  portable: { file: 'Cake.0.1.0.exe', size: '131 MB' },
} as const;
