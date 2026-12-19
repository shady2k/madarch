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
