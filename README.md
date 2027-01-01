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
- Your seat belongs to the browser you joined with. Nobody can get into it from anywhere else, even with the room code, and that includes you on a different phone or browser.
- On your turn a banner drops down and the edge of the screen glows until you've played. Android phones buzz too. iPhones don't let websites do that, so they play a soft ding instead, unless they're on silent. The gear has a switch for it.
- When someone goes out there's a banner and confetti, and their name stays gold for the rest of the round.
- Playing again shuffles the order everyone plays in. With two players, whoever went second goes first.
- The host can set a turn timer in the lobby, from 15 seconds to 3 minutes. When someone runs out of time the computer plays that turn: as well as it can with the hand helper on, or with it off using only the sets they've grouped themselves. The clock stops while nobody is there.
- The suits are sheep, alpacas, lizards, cats and elks, and the Jokers are tiny dragons. The gear at the top right can switch to stars, hearts, clubs, spades and diamonds instead. That only changes what you see, so people with different cards can play together.
- Everyone picks their own colors on their first visit: Sky, Meadow, Lilac or one of the four seasons, which have petals, suns and popsicles, leaves or snow drifting by in the background. The gear changes them later, and each browser remembers its own.
- The smiley at the top right sends everyone an emoji: a heart face, a mad face, an alarm clock for "hurry up" and nine more. It pops up by your name for a few seconds. The gear can turn emojis off.
- Cards shuffle, deal and move between hands and piles. Tap to skip a deal. The gear can turn animations off, which also stops the leaves and snow.
- Once you're done for the round, you see the hand of whoever is still playing, grouped the way they have it. A button switches between watching and just waiting. Players who are still in never see anyone's cards.
- The hand helper finds your best sets and tells you when you can go out. The host can turn it off before the game starts for a harder game.

## Where things are

| File | What it does |
| --- | --- |
| `public/rules.js` | Cards, books, runs, scoring, and the best-hand solver. Used by server and browser. |
| `src/game.js` | Turns, going out, rounds, totals. |
| `src/bot.js` | How computer players choose their moves. |
| `src/worker.js` | Rooms, connections, saving. |
| `public/app.js`, `views.js`, `hand.js`, `style.css` | What you see and touch. |
| `public/cards.js` | Drawing the cards, in either deck. The pictures are in `index.html`. |
| `public/season.js` | What drifts by in the background of a season. |
| `public/motion.js` | Card animations and confetti. |
| `public/announce.js` | The banners, short messages and buzz. |
| `public/ding.js` | The soft ding for iPhones. |
| `public/emojis.js` | The emojis players can send. Used by server and browser. |
| `public/bubbles.js` | Showing them by people's names. |
| `public/identity.js` | Which player a browser is, and which games it has played in. |
| `public/settings.js` | Each player's own settings. Color schemes are at the top of `style.css`. |

Run the tests with `npm test`.

To rename the game, change "Wild Court" in `public/index.html`, `public/views.js` and `public/app.js`.
