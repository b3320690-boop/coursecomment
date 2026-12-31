import { APP_VERSION, CHANGELOG } from "@/lib/version";
import { BackButton } from "@/components/back";

export default function ChangelogPage() {
  return (
    <div className="form-narrow">
      <BackButton />
      <h1>更新說明</h1>
      <p className="muted">目前版本：好課推推 v{APP_VERSION}</p>
      {CHANGELOG.map((entry) => (
        <section key={entry.version} className="card" style={{ marginBottom: 16 }}>
          <h2 style={{ marginTop: 0 }}>
            v{entry.version}・{entry.title}
          </h2>
          <p className="muted small">{entry.date}</p>
          <ul>
            {entry.items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
