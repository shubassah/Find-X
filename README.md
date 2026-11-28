# FindX – Community Resource & Service Finder
Render (hosting) + Firestore (database) + Firebase Auth (email-verified login). Images: Supabase Storage.

## Folder layout
```
findx/
├── server.js
├── package.json
├── Dockerfile
├── .gitignore / .dockerignore
├── serviceAccount.json      <- YOU add this (never commit it)
└── public/
    ├── index.html, app.js, styles.css, firebase-config.js
```

## Run locally
1. `npm install`
2. Firebase Console > Project settings > Service accounts > Generate new private key. Save it as `serviceAccount.json` in this folder.
3. Firebase Console: enable Authentication > Email/Password, and create the Firestore database (Native mode).
4. PowerShell: `$env:GOOGLE_APPLICATION_CREDENTIALS="./serviceAccount.json"; npm start`
5. Open http://localhost:8080

## Email verification
Creating an account sends a verification link. Login only works after the link is clicked.

## Render
- Secret File: `serviceAccount.json` (contents of the key)
- Env var: `GOOGLE_APPLICATION_CREDENTIALS=/etc/secrets/serviceAccount.json`
- Optional: `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `SUPABASE_BUCKET` for image storage
- Firebase Console > Authentication > Settings > Authorized domains: add your `*.onrender.com` domain

## Matching
score = 40 (same category) + 40 (keyword overlap) + 20 (within 10 km, scaled). Matches below 40 are hidden.
