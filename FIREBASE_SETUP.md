# Punjab Live TV Firebase setup

1. Create a Firebase project in the Google account that will own Punjab Live TV.
2. Add a Web app in Project settings and copy its config values into a local `.env` file using `.env.example`.
3. Enable Authentication > Sign-in method > Email/Password.
4. Create an administrator user in Authentication > Users.
5. Create Realtime Database and choose the region. Copy its database URL into `VITE_FIREBASE_DATABASE_URL`.
6. In Realtime Database > Rules, publish the contents of `database.rules.json`.
7. Add the five VITE_FIREBASE values as hosting/build environment variables before deploying.

The database rules allow public channel reads and authenticated writes. Only create admin accounts yourself. Do not put service-account private keys in the app or repository.
