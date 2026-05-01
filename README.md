# Cornwall Soccer

Cornwall Soccer is a phone-first team balancer for pickup games. A host creates a session, players join from a shared link, submit a self-rating plus a short anonymous peer rating set, and the app generates two balanced teams with optional between-round rebalance suggestions.

## Current Prototype

- Host dashboard for session setup, progress tracking, team generation, and round checkpoints
- Player step flow for name, role tags, self-rating, and anonymous peer ratings
- Team reveal with a pitch-style layout and role-composition summary
- Between-round rebalance proposal flow with minimal swap suggestions

## Important Limitation

This version is still a local-browser prototype. Session state is stored in `localStorage`, so different devices do not share the same live session yet. Deploying it to Vercel is fine for design review and code sharing, but real cross-phone game-night usage still needs a backend or hosted realtime data store.

## Development

```bash
npm install
npm run dev
```

## Production Build

```bash
npm run build
```
