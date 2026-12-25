export const REPO_URL = 'https://github.com/hasnaat93/faultline-rca';

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <p>
        Portfolio project by Hasnat Ahmed · synthetic data · <a href={REPO_URL}>source on GitHub</a>
      </p>
    </footer>
  );
}
