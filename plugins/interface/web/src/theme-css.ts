export const themeCss = `
select {
  max-width: 100%;
  min-height: 32px;
  margin-bottom: 0.75rem;
  font: inherit;
}
h1,
h2 {
  font-family: "Source Serif 4", Georgia, serif;
  letter-spacing: normal;
}
h1 {
  font-size: 26px;
}
h2 {
  font-size: 17px;
}
article {
  max-width: 74ch;
  line-height: 1.6;
}
article img {
  max-width: 100%;
}
dt {
  font-weight: 600;
}
dd {
  margin-inline-start: 0;
  overflow-wrap: anywhere;
}
section,
td,
a {
  overflow-wrap: anywhere;
}
.ui-page {
  display: grid;
  gap: 1rem;
}
.ui-space-switcher {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
}
.ui-search {
  display: grid;
  gap: 0.5rem;
}
.ui-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  margin: 0;
  padding: 0.75rem 1.25rem 0;
}
.ui-tabs a {
  padding: 0.35rem 0.7rem;
  border: 1px solid var(--border);
  border-radius: 0.4rem;
}
.ui-provenance-badge {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.82rem;
  color: var(--muted);
  position: relative;
}
.ui-provenance-chip {
  padding: 0.1rem 0.45rem;
  border: 1px solid var(--border);
  border-radius: 0.3rem;
  background: var(--surface-card);
}
.ui-glossary-term {
  padding: 0.1rem 0.45rem;
  font-size: 0.82rem;
  border-style: dashed;
}
.ui-glossary-tooltip {
  position: absolute;
  top: 100%;
  left: 0;
  z-index: 10;
  max-width: 24rem;
  padding: 0.5rem 0.65rem;
  background: var(--surface-card);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 0.4rem;
}
@media (prefers-color-scheme: dark) {
  :root {
    --surface-ground: #11100e;
    --surface-page: #181614;
    --surface-card: #211f1c;
    --text: #f5f2ec;
    --border: rgba(255, 252, 245, 0.19);
    --accent: #4fd19b;
    --muted: #c2b9ad;
    --selection: #21372e;
    --risk: #ffa797;
  }
  .diagram {
    background: #faf9f7;
    color: #181614;
    color-scheme: light;
  }
}
`;
