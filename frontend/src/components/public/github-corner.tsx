import { Github } from "iconoir-react";

const PROJECT_URL = "https://github.com/IllusorySummer/lljj.git";

export function GithubCorner() {
  return (
    <a
      className="github-corner"
      href={PROJECT_URL}
      target="_blank"
      rel="noreferrer noopener"
      aria-label="在 GitHub 打开项目"
      title="GitHub"
    >
      <Github className="github-corner-icon" aria-hidden="true" />
    </a>
  );
}
