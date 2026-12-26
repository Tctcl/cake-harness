/** Everything that differs from project to project. Copy the website, then change this file, content/ and src/data, and src/styles/tokens.css. */
export const site = {
  name: 'Cake',
  url: 'https://candleon.top',
  title: {
    en: 'Cake: one calm place for your AI agents',
    de: 'Cake: ein ruhiger Ort für deine KI-Agenten',
  },
  description: {
    en: 'Run AI agents on your own server and reach them from your computer, your phone and the terminal. Free and open source. Early alpha.',
    de: 'Lass KI-Agenten auf deinem eigenen Server laufen und nutze sie am Computer, am Handy und im Terminal. Kostenlos und Open Source. Frühe Alpha.',
  },
  repo: 'https://github.com/Tctcl/cake-harness',
  developers: { en: 'https://tctcl.dev/apps/cake/', de: 'https://tctcl.dev/de/apps/cake/' },
  discord: 'https://discord.gg/8jUj3m6ceK',
  security: 'mailto:security@tctcl.de',
  /** For the imprint. The postal address is not in here: see src/lib/legal.ts. */
  owner: 'Luke Hohlin',
  business: 'Tctcl Labs',
  email: 'contact@tctcl.de',
} as const;
