# Bid-O-Matic

Auction fee calculator and bid tracker for online auctions (i-bidder, the-saleroom and similar). Live at https://paulmackinnon.github.io/bid-o-matic/

## What it does

- Works out the all-in cost of a hammer price: buyer's premium, platform fee, flat lot fee and VAT, set per auction house.
- Max bid mode works backwards from an all-in budget and rounds down to a bid you can actually place, using the UK 2-5-8 increment ladder or the house's own table.
- Basket of lots with watching / won / lost status, a spending cap, and the price each lot actually went for.
- CSV export, JSON backup and restore, undo for deletions.
- Installs to the home screen and works offline once it has been opened with signal.

Data stays in the browser on the device (localStorage). Nothing is sent anywhere.

## Files

| File | Purpose |
|---|---|
| `index.html` | The built app (generated, don't edit by hand) |
| `sw.js` | Offline support (generated) |
| `manifest.webmanifest`, `*.png` | Home-screen install and icons (drawn from `src/icon.svg`) |
| `src/app.jsx` | The app source; edit this |
| `src/index.template.html` | Page shell the build fills in |
| `build.mjs` | Build script |

## Changing it

```
npm install
npm run build
```

This rebuilds `index.html` and `sw.js` in the repo root. Commit both.
