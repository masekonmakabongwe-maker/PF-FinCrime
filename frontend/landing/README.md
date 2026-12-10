# PF FinCrime landing site

Static marketing site: what financial crime is, the two suites, business impact and governance. No build step. Open `index.html` or serve the folder with any static host. Deployed at https://pf-fincrime.vercel.app/.

The product itself (sign-in, command centre, both suites, admin console) is the separate UI mock in `../product-site/`.

## Screens

| File | Screen |
|---|---|
| `index.html` | Landing: what financial crime is, animated suites section, business impact, governance, call to action |
| `fraud-management.html` | Card Fraud Management Suite: hero, benefits and a six-step animated stepper with stage mockups |
| `cdd.html` | Customer Due Diligence Suite: hero, benefits and a five-step animated stepper with stage mockups |

"Book a demo" is a popup, not a page: `assets/demo.js` adds it to every page. Any link with `data-demo` opens it (`data-demo="Card fraud"`, `"Due diligence"` or `"Both suites"` pre-selects the interest), and `#demo` in the URL opens it on load. The form validates and shows a thank-you state but does not send anywhere yet.

Every "Sign in" button links to https://fincrime-app.vercel.app/login (`PRODUCT_URL` in `assets/app.js`). When these pages are served by the product app itself (localhost:8000, fincrime-app) the links become `/login` on the same site; only the standalone marketing site (pf-fincrime.vercel.app) keeps the full URL.

## Deploy to Vercel

```
cd D:\Milan\FinCrime\landing-site
vercel --prod
```
The folder keeps its `.vercel/` link to the existing project, so the rename does not create a new project. `vercel.json` turns on clean URLs (`/cdd` instead of `/cdd.html`) and marks the site noindex while it is a preview.

## Design

`assets/tokens.css` is the shared token file (T03); the product mock reuses the same values. `assets/site.css` holds base page styles. `assets/landing.css` holds the newer blocks (hero graph, suites animation, impact and governance, stage mockups, stepper). `assets/img/` holds the six line illustrations behind the "What is financial crime" tiles (theme purple and teal SVGs). `assets/app.js` handles navigation and the stepper; `assets/landing.js` the landing animations. Animations stop under `prefers-reduced-motion`. Font: Outfit.

## Copy

Benefit-led, minimal. No architecture or agent lists on purpose. Final messaging comes from T13.
