import { media } from "./api";
import { Page } from "./item";

const OPTIONS: [string, [string, string][]][] = [
  ["1. Side by side", [["side.png", "The queue and an item, side by side"]]],
  ["2. One at a time", [["one.png", "One item, with the next ones above it"]]],
  [
    "3. Full width",
    [
      ["wide.png", "The queue as a full-width table"],
      ["wide-item.png", "An item in a panel over the table"],
      ["wide-menu.png", "The sections in a menu"],
    ],
  ],
];

export function Together() {
  return (
    <Page>
      <main className="adm-together">
        <h1>The three layouts on a computer</h1>
        {OPTIONS.map(([name, pictures]) => (
          <section key={name}>
            <h2>{name}</h2>
            {pictures.map(([file, alt]) => (
              <a key={file} href={media(file)} aria-label={`${alt}, larger`}>
                <img src={media(file)} alt={alt} />
              </a>
            ))}
          </section>
        ))}
      </main>
    </Page>
  );
}
