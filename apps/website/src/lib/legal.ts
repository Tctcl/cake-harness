import 'server-only';
import { site } from '../site.config.ts';
import type { Language } from './language.ts';

/**
 * This repository is public, so the postal address is never written down here.
 * It comes from the build variable SITE_POSTAL_ADDRESS, for example "Musterweg 1, 12345 Musterstadt".
 */
function postalAddress(): string {
  const address = process.env.SITE_POSTAL_ADDRESS?.trim();
  if (!address) throw new Error('SITE_POSTAL_ADDRESS is missing. The imprint needs a postal address, so the website is not built without it.');
  return address;
}

export interface LegalBlock {
  readonly heading?: string;
  readonly text: readonly string[];
}

export interface LegalText {
  readonly title: string;
  readonly description: string;
  readonly note?: string;
  readonly blocks: readonly LegalBlock[];
  readonly date: string;
}

export function imprint(language: Language): LegalText {
  const address = postalAddress();
  if (language === 'de') {
    return {
      title: 'Impressum',
      description: 'Anbieterangaben für candleon.top.',
      blocks: [
        { heading: 'Angaben gemäß § 5 DDG', text: [`${site.owner}, ${site.business}`, `${address}, Deutschland`] },
        { heading: 'Kontakt', text: [`E-Mail: ${site.email}`] },
        { heading: 'Verantwortlich für den Inhalt nach § 18 Abs. 2 MStV', text: [`${site.owner}, ${address}, Deutschland`] },
        {
          heading: 'Urheberrecht',
          text: [`© ${site.owner}. Cake und diese Website sind Open Source und stehen unter der MIT-Lizenz.`],
        },
        {
          heading: 'Haftung für Links',
          text: [
            'Diese Website enthält Links zu externen Websites, auf deren Inhalte ich keinen Einfluss habe. Für diese Inhalte ist der jeweilige Anbieter verantwortlich. Zum Zeitpunkt der Verlinkung waren keine Rechtsverstöße erkennbar.',
          ],
        },
      ],
      date: 'Stand: Dezember 2026',
    };
  }
  return {
    title: 'Imprint',
    description: 'Provider details for candleon.top.',
    note: 'This is a translation. The German text is the binding one.',
    blocks: [
      { heading: 'Details under § 5 DDG (German Digital Services Act)', text: [`${site.owner}, ${site.business}`, `${address}, Germany`] },
      { heading: 'Contact', text: [`Email: ${site.email}`] },
      { heading: 'Responsible for the content under § 18 (2) MStV', text: [`${site.owner}, ${address}, Germany`] },
      { heading: 'Copyright', text: [`© ${site.owner}. Cake and this website are open source under the MIT license.`] },
      {
        heading: 'Liability for links',
        text: [
          'This website links to external websites whose content I have no influence over. Their provider is responsible for that content. No legal violations were apparent at the time of linking.',
        ],
      },
    ],
    date: 'As of December 2026',
  };
}

export function privacy(language: Language): LegalText {
  const address = postalAddress();
  if (language === 'de') {
    return {
      title: 'Datenschutzerklärung',
      description: 'Welche Daten candleon.top verarbeitet.',
      blocks: [
        { text: ['Diese Erklärung gilt für die Website candleon.top. Sie gilt nicht für Cake-Server, die andere betreiben.'] },
        { heading: 'Verantwortlicher', text: [`${site.owner}, ${address}, Deutschland`, `E-Mail: ${site.email}`] },
        {
          heading: 'Server-Logfiles',
          text: [
            'Beim Aufruf einer Seite verarbeitet der Server die technisch notwendigen Daten: IP-Adresse, Zeitpunkt, aufgerufene Adresse und Angaben zum Browser (User-Agent). Das dient der Auslieferung der Seite und der Sicherheit des Betriebs. Rechtsgrundlage ist Art. 6 Abs. 1 lit. f DSGVO. Server-Logfiles werden nach spätestens 7 Tagen gelöscht.',
          ],
        },
        {
          heading: 'Helles oder dunkles Design',
          text: [
            'Wenn Sie zwischen hellem und dunklem Design wechseln, merkt sich Ihr Browser diese Wahl. Sie bleibt auf Ihrem Gerät und wird nicht an den Server geschickt. Das ist für die von Ihnen gewünschte Funktion nötig (§ 25 Abs. 2 Nr. 2 TDDDG). Sie können den Eintrag jederzeit in Ihrem Browser löschen.',
          ],
        },
        {
          heading: 'Suche in der Anleitung',
          text: ['Die Suche läuft in Ihrem Browser. Was Sie eingeben, wird nicht übertragen.'],
        },
        {
          heading: 'Was diese Website nicht macht',
          text: ['Sie setzt keine Cookies, misst keine Zugriffe und lädt nichts von anderen Servern. Links zu GitHub, Discord und anderen Websites übertragen erst dann Daten dorthin, wenn Sie sie anklicken.'],
        },
        {
          heading: 'Ihre Rechte',
          text: [
            'Sie haben das Recht auf Auskunft (Art. 15 DSGVO), Berichtigung (Art. 16), Löschung (Art. 17), Einschränkung der Verarbeitung (Art. 18), Datenübertragbarkeit (Art. 20) und Widerspruch (Art. 21) sowie das Recht, sich bei einer Aufsichtsbehörde zu beschweren (Art. 77). Eine Nachricht an die oben genannte E-Mail-Adresse genügt.',
          ],
        },
      ],
      date: 'Stand: Dezember 2026',
    };
  }
  return {
    title: 'Privacy policy',
    description: 'What data candleon.top processes.',
    note: 'This is a translation. The German text is the binding one.',
    blocks: [
      { text: ['This policy covers the website candleon.top. It does not cover Cake servers that other people run.'] },
      { heading: 'Controller', text: [`${site.owner}, ${address}, Germany`, `Email: ${site.email}`] },
      {
        heading: 'Server log files',
        text: [
          'When you open a page, the server processes the data it technically needs: IP address, time, the requested address and details about the browser (user agent). This serves the delivery of the page and the security of the operation. The legal basis is Art. 6 (1) (f) GDPR. Server log files are deleted after 7 days at the latest.',
        ],
      },
      {
        heading: 'Light or dark theme',
        text: [
          'If you switch between the light and the dark theme, your browser remembers that choice. It stays on your device and is not sent to the server. This is needed for the function you asked for (§ 25 (2) no. 2 TDDDG). You can delete the entry in your browser at any time.',
        ],
      },
      { heading: 'Search in the docs', text: ['The search runs in your browser. What you type is not transmitted.'] },
      {
        heading: 'What this website does not do',
        text: ['It sets no cookies, measures no visits and loads nothing from other servers. Links to GitHub, Discord and other websites only send data there when you click them.'],
      },
      {
        heading: 'Your rights',
        text: [
          'You have the right to information (Art. 15 GDPR), rectification (Art. 16), erasure (Art. 17), restriction of processing (Art. 18), data portability (Art. 20) and objection (Art. 21), and the right to complain to a supervisory authority (Art. 77). A message to the email address above is enough.',
        ],
      },
    ],
    date: 'As of December 2026',
  };
}
