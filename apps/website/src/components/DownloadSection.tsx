import Link from 'next/link';
import { release } from '../data/release.ts';
import { site } from '../site.config.ts';

const fileUrl = (file: string) => `${site.repo}/releases/download/${release.tag}/${file}`;

export function DownloadSection() {
  return (
    <section id="download" className="band">
      <div className="site-container">
        <div className="section-header">
          <span className="section-kicker">Download · {release.label}</span>
          <h2 className="section-title">Get the desktop app</h2>
          <p className="section-lead">
            The app connects to a Cake server. Set one up <a href="#deploy">below</a>, or ask the
            person who invited you for the address. On a phone you don&apos;t need a download: open
            the address in the browser and <Link href="/docs/phone/">add it to your home screen</Link>.
          </p>
        </div>

        <p className="alpha-note">
          This is an early alpha. Things break, and an update may not keep your data. Make
          backups, and don&apos;t rely on it for important work yet. The files aren&apos;t signed,
          so Windows and macOS show a warning the first time.{' '}
          <Link href="/docs/install-desktop/">How to install it</Link>
        </p>

        <div className="download-grid">
          {release.downloads.map((item) => (
            <article key={item.system} className="download-card">
              <h3>{item.system}</h3>
              <p>{item.note}</p>
              <a className="btn btn--primary" href={fileUrl(item.file)}>
                Download for {item.system}
                <span className="download-card__size">{item.size}</span>
              </a>
            </article>
          ))}
        </div>

        <p className="download-more">
          Also: <a href={fileUrl(release.portable.file)}>Windows without installing</a> (
          {release.portable.size}) ·{' '}
          <a href={`${site.repo}/releases/tag/${release.tag}`}>All files and checksums</a>
        </p>
      </div>
    </section>
  );
}
