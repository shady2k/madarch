export const shellCss = `
:root {
  color-scheme: light dark;
  font:
    15px/1.55 system-ui,
    sans-serif;
  background: var(--surface-page);
  color: var(--text);
  --surface-ground: #eae6e1;
  --surface-page: #faf9f7;
  --surface-card: #ffffff;
  --text: #181614;
  --selection: #dce8de;
  --risk: #a13725;
  --border: rgba(25, 23, 20, 0.19);
  --accent: #0f6850;
  --muted: #625b54;
}
* {
  box-sizing: border-box;
}
body {
  margin: 0;
  min-height: 100vh;
  display: grid;
  grid-template-columns: 15.5rem minmax(0, 1fr);
}
.sidebar {
  background: var(--surface-ground);
  border-inline-end: 1px solid var(--border);
  padding: 2rem 1.25rem;
}
.brand {
  font-size: 1.65rem;
  font-weight: 730;
  letter-spacing: -0.05em;
  color: var(--text);
  text-decoration: none;
}
main {
  width: min(100%, 78rem);
  padding: clamp(1.25rem, 5vw, 4.5rem);
}
h1 {
  font-size: clamp(1.7rem, 4vw, 2.8rem);
  letter-spacing: -0.04em;
  line-height: 1.1;
  margin: 0.5rem 0 1.3rem;
}
h2 {
  font-size: 1.08rem;
}
a {
  color: var(--accent);
}
nav {
  margin-top: 2rem;
}
nav h2 {
  margin: 1.4rem 0.6rem 0.25rem;
  font-size: 0.8rem;
  color: var(--muted);
  overflow-wrap: anywhere;
}
nav a {
  display: block;
  padding: 0.45rem 0.65rem;
  text-decoration: none;
  border-radius: 0.4rem;
  color: inherit;
}
nav a:hover,
nav a[aria-current="page"] {
  background: var(--selection);
  color: var(--accent);
}
input,
button,
textarea {
  font: inherit;
  padding: 0.5rem 0.75rem;
  border-radius: 0.4rem;
  border: 1px solid #9fa79a;
}
input,
textarea {
  background: var(--surface-card);
  color: inherit;
}
textarea {
  display: block;
  width: 100%;
  margin: 0.4rem 0 0.75rem;
  font-family: ui-monospace, monospace;
}
button {
  background: var(--selection);
  cursor: pointer;
}
button:disabled {
  cursor: wait;
}
.table-scroll {
  overflow: auto;
  margin-top: 1rem;
}
table {
  width: 100%;
  border-collapse: collapse;
  background: var(--surface-card);
}
th,
td {
  padding: 0.7rem 0.8rem;
  border-bottom: 1px solid var(--border);
  text-align: start;
  vertical-align: top;
}
th {
  background: var(--surface-ground);
}
.record-section {
  border-top: 1px solid var(--border);
  margin-top: 1.5rem;
  padding-top: 0.5rem;
}
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  padding: 1rem;
  background: var(--surface-ground);
  border-radius: 0.4rem;
}
.diagram {
  overflow: auto;
  background: var(--surface-card);
  padding: 1rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
}
.diagram svg {
  display: block;
  max-width: 100%;
  height: auto;
  margin: auto;
}
[role="alert"] {
  color: var(--risk);
}
@media (max-width: 650px) {
  body {
    display: block;
  }
  .sidebar {
    padding: 0.8rem 1.2rem;
    border-inline-end: none;
    border-bottom: 1px solid var(--border);
  }
  nav {
    margin-top: 0.55rem;
  }
}

`;
