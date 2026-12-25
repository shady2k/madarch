import assert from "node:assert/strict";
import { test } from "node:test";
import { gitConnection } from "../plugins/source/git/src/connection.ts";

function rejectsWithCode(run: () => unknown, code: string): void {
  assert.throws(run, (error: Error & { code?: string }) => {
    assert.equal(error.code, code);
    return true;
  });
}

const invalidUrls = [
  "http://github.com/acme/repo.git",
  "https://user@github.com/acme/repo.git",
  "https://user:secret@github.com/acme/repo.git",
  "https://github.com/acme/repo.git?token=fixture",
  "https://github.com/acme/repo.git#main",
  "https://github.com/",
  "file:///srv/repo",
];

void test("remote Git accepts any valid HTTPS or SSH host when the host allowlist is unset", () => {
  for (const connection of [gitConnection({}), gitConnection({ hosts: [] })]) {
    assert.equal(connection.title("https://gitlab.example/acme/repo.git", "/cache"), "repo");
    assert.equal(connection.title("ssh://git@github.com/acme/projects.git", "/cache"), "projects");
    for (const location of invalidUrls) {
      rejectsWithCode(() => connection.title(location, "/cache"), "source_git_url_invalid");
    }
  }
});

void test("remote Git keeps the strict host allowlist when configured and basic URL validation intact", () => {
  const connection = gitConnection({ hosts: ["github.com"] });
  assert.equal(connection.title("https://github.com/acme/repo.git", "/cache"), "repo");
  assert.equal(connection.title("ssh://git@github.com/acme/projects.git", "/cache"), "projects");
  rejectsWithCode(
    () => connection.title("https://gitlab.example/acme/repo.git", "/cache"),
    "source_git_host_not_allowed",
  );
  rejectsWithCode(
    () => connection.title("ssh://git@github.com.evil.example/acme/repo.git", "/cache"),
    "source_git_host_not_allowed",
  );
  for (const location of invalidUrls) {
    rejectsWithCode(() => connection.title(location, "/cache"), "source_git_url_invalid");
  }
});
