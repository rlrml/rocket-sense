import { ExternalLink, Github, Info, Mail, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { getProcessingVersion } from "../api";
import { commitShaForUrl, shortCommitSha } from "../gitSha";
import type { ProcessingVersionResponse } from "../types";
import { formatDate } from "./shared";

const ABOUT_REPOS = [
  {
    name: "rocket-sense",
    url: "https://github.com/rlrml/rocket-sense",
    description: "Replay analytics backend and web app (this site).",
  },
  {
    name: "subtr-actor",
    url: "https://github.com/rlrml/subtr-actor",
    description: "Rocket League replay parsing and stat extraction.",
  },
];

export function AboutPage() {
  const [version, setVersion] = useState<ProcessingVersionResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    getProcessingVersion()
      .then((response) => {
        if (!cancelled) {
          setVersion(response);
          setError(null);
        }
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setError(caught instanceof Error ? caught.message : "Failed to load version.");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const subtrActorSha = version?.subtr_actor_git_sha ?? null;
  const subtrActorCommitTimestamp = version?.subtr_actor_git_commit_timestamp ?? null;
  const rocketSenseSha = version?.rocket_sense_git_sha ?? null;
  const rocketSenseCommitTimestamp = version?.rocket_sense_git_commit_timestamp ?? null;

  return (
    <section className="page about-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">About</p>
          <h1>About Rocket Sense</h1>
        </div>
      </header>

      <p className="page-header-note">
        Rocket Sense is a Rocket League replay analytics service. Upload your replays and it parses
        them with subtr-actor to derive per-player and per-group stats, mechanics, kickoffs, and
        event breakdowns.
      </p>

      <div className="about-section">
        <h2>Server version</h2>
        {loading ? (
          <div className="status-line">
            <RefreshCw size={16} className="spin" />
            Loading
          </div>
        ) : null}
        {error ? <div className="status-line error">{error}</div> : null}
        {version ? (
          <table className="version-breakdown-table about-version-table">
            <tbody>
              <tr>
                <th scope="row">Event schema</th>
                <td>{version.event_stream_schema_version}</td>
              </tr>
              <tr>
                <th scope="row">Extractor</th>
                <td>
                  {version.extractor_name} {version.extractor_version}
                </td>
              </tr>
              <tr>
                <th scope="row">subtr-actor</th>
                <td>
                  {version.subtr_actor_version}
                  <CommitMetadata
                    sha={subtrActorSha}
                    timestamp={subtrActorCommitTimestamp}
                    repositoryUrl="https://github.com/rlrml/subtr-actor"
                  />
                </td>
              </tr>
              <tr>
                <th scope="row">rocket-sense</th>
                <td>
                  {rocketSenseSha || rocketSenseCommitTimestamp ? (
                    <CommitMetadata
                      sha={rocketSenseSha}
                      timestamp={rocketSenseCommitTimestamp}
                      repositoryUrl="https://github.com/rlrml/rocket-sense"
                    />
                  ) : (
                    <span className="subtle">unknown</span>
                  )}
                </td>
              </tr>
            </tbody>
          </table>
        ) : null}
      </div>

      {version && version.schema_changelog.length > 0 ? (
        <div className="about-section">
          <h2>Event schema changelog</h2>
          <table className="version-breakdown-table">
            <thead>
              <tr>
                <th>Version</th>
                <th>Note</th>
              </tr>
            </thead>
            <tbody>
              {version.schema_changelog
                .slice()
                .reverse()
                .map((entry) => (
                  <tr key={entry.version}>
                    <td>{entry.version}</td>
                    <td>{entry.note}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <div className="about-section">
        <h2>Open source</h2>
        <p className="muted-text">
          Rocket Sense is built in the open. Issues and contributions are welcome.
        </p>
        <div className="about-link-grid">
          {ABOUT_REPOS.map((repo) => (
            <a
              key={repo.name}
              className="about-link-card"
              href={repo.url}
              target="_blank"
              rel="noreferrer"
            >
              <Github size={20} />
              <span className="about-link-text">
                <strong>{repo.name}</strong>
                <span>{repo.description}</span>
              </span>
              <ExternalLink size={16} className="about-link-arrow" />
            </a>
          ))}
        </div>
      </div>

      <div className="about-section">
        <h2>Contact</h2>
        <div className="about-link-grid">
          <a
            className="about-link-card"
            href="https://github.com/rlrml/rocket-sense/issues"
            target="_blank"
            rel="noreferrer"
          >
            <Info size={20} />
            <span className="about-link-text">
              <strong>Report an issue</strong>
              <span>Bugs and feature requests on GitHub</span>
            </span>
            <ExternalLink size={16} className="about-link-arrow" />
          </a>
          <a className="about-link-card" href="mailto:IvanMalison@gmail.com">
            <Mail size={20} />
            <span className="about-link-text">
              <strong>Email</strong>
              <span>IvanMalison@gmail.com</span>
            </span>
          </a>
        </div>
      </div>
    </section>
  );
}

function CommitMetadata({
  sha,
  timestamp,
  repositoryUrl,
}: {
  sha: string | null;
  timestamp: string | null;
  repositoryUrl: string;
}) {
  const commitSha = commitShaForUrl(sha);
  return (
    <>
      {commitSha ? (
        <>
          {" "}
          <a
            className="git-sha"
            href={`${repositoryUrl}/commit/${commitSha}`}
            target="_blank"
            rel="noreferrer"
            title={sha ?? commitSha}
          >
            {shortCommitSha(sha)}
          </a>
        </>
      ) : null}
      {timestamp ? (
        <>
          {" "}
          <time className="subtle" dateTime={timestamp}>
            {formatDate(timestamp)}
          </time>
        </>
      ) : null}
    </>
  );
}

export function NotFoundPage() {
  return (
    <section className="page">
      <h1>Not found</h1>
      <Link className="primary-link" to="/replays">
        Go to replays
      </Link>
    </section>
  );
}
