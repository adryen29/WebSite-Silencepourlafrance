# NewChat — installation dans ton projet Aav-Server

Cette app est **totalement séparée** de ton chat/jeux existants. Elle ajoute
juste une nouvelle page (`/newchat`) et de nouvelles routes, sans toucher à
une seule ligne de ton `server.js` actuel — sauf 3 lignes d'ajout ci-dessous.

## 1. Copier les fichiers dans ton repo

Copie dans ton projet `Aav-Server` :
- `newchat.js` → à la racine, à côté de `server.js`
- `public/newchat/` (tout le dossier) → dans ton dossier `public/` existant

## 2. Installer les dépendances

```bash
npm install bcryptjs jsonwebtoken express-rate-limit
```//
(`express` et `socket.io` sont déjà dans ton projet)

## 3. Ajouter 3 lignes dans ton `server.js`

Juste après la ligne où `io` est créé :
```js
const io = new Server(server, { maxHttpBufferSize: 5e6 });
```

Ajoute :
```js
require('./newchat.js')(app, io);
```

Et juste après :
```js
const app = express();
```

Ajoute (si tu ne l'as pas déjà) :
```js
app.use(express.json());
```

C'est tout. Rien d'autre ne change dans ton fichier.

## 4. Variable d'environnement (important pour la sécurité)

Sur Render : Dashboard → ton service → **Environment** → ajoute :
- `NEWCHAT_JWT_SECRET` = une longue chaîne aléatoire (ex: génère avec `openssl rand -hex 32`)

Sans ça, les sessions des utilisateurs seront invalidées à chaque redémarrage
du serveur (pas grave pour tester, à corriger avant un vrai lancement).

## 5. Déployer

Push sur GitHub comme d'habitude, Render redéploie automatiquement.
Ton app sera accessible sur : `https://silencepourlafrance.onrender.com/newchat`

## ⚠️ Limitation importante à connaître

Le plan gratuit de Render a un **disque éphémère** : le fichier
`data/newchat-users.json` (qui stocke les comptes) peut être réinitialisé à
chaque redéploiement ou redémarrage du service. Pour une vraie persistance
des comptes en production, il faudra brancher une vraie base de données
(Render propose du PostgreSQL gratuit) — dis-moi si tu veux que je fasse
cette migration, c'est un ajout simple une fois que tu valides le reste.

Autre point lié au chiffrement de bout en bout (c'est voulu, pas un bug) :
la clé privée de chaque utilisateur ne vit que dans le navigateur où il
s'est inscrit. S'il se connecte depuis un autre téléphone/navigateur, il
pourra se connecter à son compte mais ne pourra pas déchiffrer les messages
tant qu'il n'est pas revenu sur l'appareil d'origine. C'est le prix normal
d'un vrai chiffrement E2E (même Signal et WhatsApp ont cette contrainte).
