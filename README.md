# Wild Court

A card game for the family, played in the browser. Same rules as Five Crowns: five suits, eleven rounds, a new wild card each round, lowest score wins. One person makes a room, everyone else joins with the four-letter code or the link. 2 to 7 players, and any of them can be computer players, so you can play on your own.

## Play on your own computer

Needs [Node](https://nodejs.org) 22 or newer.

```
npm install
npm run dev
```

Open http://localhost:8787. Phones on the same wifi can join at `http://<your computer's IP address>:8787`.

## Put it online

The game runs on Cloudflare Workers, which has a free plan. Either:

- **From the Cloudflare website:** make an account, go to Workers & Pages, create an application, and import this GitHub repository. The settings in `wrangler.jsonc` are picked up automatically. Every push to the main branch then updates the site.
- **From your computer:** `npm install`, then `npm run deploy`. It opens a browser to log in the first time.

You get an address like `wild-court.<your-name>.workers.dev` to share.

## Good to know

- Games are saved after every move, so you can close the page and come back days later. A room is deleted after 30 days without play.
- The home page lists the games you've played in on that browser, so you can get back into any of them. Refreshing or losing connection keeps your seat, and so does Main menu, behind the gear.
- If someone drops out, the host can play their turn or remove them (tap their name). Someone who was removed can come back: with the same cards if that round is still going, otherwise at the next deal. A round they missed counts as that round's highest score. Choosing Leave game is for good.
- On a new device, or if your browser forgot you, enter the room code and pick your name. The host has to let you in, so nobody can take your seat with just the code.
- Everyone picks their own colors (Sky, Meadow or Lilac) on their first visit. The gear at the top right changes them later, and each browser remembers its own.
- Cards shuffle, deal and move between hands and piles. Tap to skip a deal, or turn animations off with the gear.
- Once you're done for the round, you see the hand of whoever is still playing. A button switches between watching and just waiting. Players who are still in never see anyone's cards.
- The hand helper finds your best sets and tells you when you can go out. The host can turn it off before the game starts for a harder game.

## Where things are

| File | What it does |
| --- | --- |
| `public/rules.js` | Cards, books, runs, scoring, and the best-hand solver. Used by server and browser. |
| `src/game.js` | Turns, going out, rounds, totals. |
| `src/bot.js` | How computer players choose their moves. |
| `src/worker.js` | Rooms, connections, saving. |
| `public/app.js`, `views.js`, `hand.js`, `style.css` | What you see and touch. |
| `public/motion.js` | Card animations. |
| `public/rooms.js` | Which games a browser has played in. |
| `public/settings.js` | Each player's own settings. Color schemes are at the top of `style.css`. |

Run the tests with `npm test`.

To rename the game, change "Wild Court" in `public/index.html`, `public/views.js` and `public/app.js`.
