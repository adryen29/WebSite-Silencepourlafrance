/**
 * NEWCHAT — application de chat séparée, indépendante du chat/jeux existants.
 * S'installe en 3 lignes dans server.js (voir INTEGRATION.md), sans toucher
 * une seule ligne du code existant.
 *
 * Sécurité :
 *  - Comptes avec mot de passe (bcrypt, salage automatique)
 *  - Sessions signées (JWT)
 *  - Rate limiting sur les routes d'authentification
 *  - Chiffrement de bout en bout (E2E) : le serveur ne voit jamais les
 *    messages en clair, seulement des blobs chiffrés (voir public/newchat/index.html)
 */
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');

module.exports = function setupNewChat(app, io) {
    const JWT_SECRET = process.env.NEWCHAT_JWT_SECRET || process.env.JWT_SECRET || ('NEWCHAT_DEV_SECRET_' + Math.random());
    if (!process.env.NEWCHAT_JWT_SECRET && !process.env.JWT_SECRET) {
        console.warn('/!\\ NEWCHAT_JWT_SECRET non défini. Ajoute-le dans les variables d\'environnement Render pour des sessions stables.');
    }

    const DATA_FILE = path.join(__dirname, 'data', 'newchat-users.json');
    function loadUsers() {
        // Sans prototype : un pseudo comme "__proto__" ne peut pas être confondu avec un compte
        try { return Object.assign(Object.create(null), fs.existsSync(DATA_FILE) ? JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')) : {}); }
        catch (e) { return Object.create(null); }
    }
    function saveUsers(users) {
        fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
        fs.writeFileSync(DATA_FILE, JSON.stringify(users, null, 2));
    }

    // --- Fichiers statiques de la nouvelle appli, servis sous /newchat ---
    app.use('/newchat', require('express').static(path.join(__dirname, 'public', 'newchat')));

    const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, message: { error: 'Trop de tentatives, réessaie plus tard.' } });

    // --- Auth ---
    app.post('/api/newchat/register', authLimiter, async (req, res) => {
        const { username, password, publicKey } = req.body || {};
        if (!username || !password || !publicKey) return res.status(400).json({ error: 'Champs manquants.' });
        if (typeof username !== 'string' || typeof password !== 'string' || typeof publicKey !== 'object') return res.status(400).json({ error: 'Champs invalides.' });
        if (username.length < 3 || username.length > 20) return res.status(400).json({ error: 'Pseudo : 3 à 20 caractères.' });
        if (password.length < 8) return res.status(400).json({ error: 'Mot de passe : 8 caractères minimum.' });

        const users = loadUsers();
        const key = username.toLowerCase();
        if (users[key]) return res.status(409).json({ error: 'Ce pseudo est déjà pris.' });

        const passwordHash = await bcrypt.hash(password, 12);
        users[key] = { username, passwordHash, publicKey, createdAt: Date.now() };
        saveUsers(users);

        const token = jwt.sign({ username }, JWT_SECRET, { expiresIn: '30d' });
        res.json({ token, username });
    });

    app.post('/api/newchat/login', authLimiter, async (req, res) => {
        const { username, password } = req.body || {};
        if (!username || !password) return res.status(400).json({ error: 'Champs manquants.' });
        if (typeof username !== 'string' || typeof password !== 'string') return res.status(400).json({ error: 'Champs invalides.' });

        const users = loadUsers();
        const user = users[username.toLowerCase()];
        if (!user) return res.status(401).json({ error: 'Pseudo ou mot de passe incorrect.' });

        const valid = await bcrypt.compare(password, user.passwordHash);
        if (!valid) return res.status(401).json({ error: 'Pseudo ou mot de passe incorrect.' });

        const token = jwt.sign({ username: user.username }, JWT_SECRET, { expiresIn: '30d' });
        res.json({ token, username: user.username, publicKey: user.publicKey });
    });

    function verifyToken(token) {
        try { return jwt.verify(token, JWT_SECRET); } catch (e) { return null; }
    }

    // --- Socket.io namespace ISOLÉ : aucun événement ne peut entrer en
    // collision avec le chat/jeux existants (namespace différent = univers séparé) ---
    const nsp = io.of('/newchat');

    let rooms = Object.assign(Object.create(null), { 'general': { users: [] } });
    let socketsByUsername = {};

    function emitRooms() {
        const list = Object.keys(rooms).map(n => ({ name: n, userCount: rooms[n].users.length, isGlobal: n === 'general' }));
        nsp.emit('room list', list);
    }

    nsp.use((socket, next) => {
        const token = socket.handshake.auth && socket.handshake.auth.token;
        const payload = verifyToken(token);
        if (!payload) return next(new Error('unauthorized'));
        socket.username = payload.username;
        next();
    });

    nsp.on('connection', (socket) => {
        socketsByUsername[socket.username] = socket.id;
        emitRooms();

        socket.on('check login', (data) => {
            const room = data && typeof data.room === 'string' ? data.room.trim().slice(0, 30) : '';
            if (!room) return;
            if (!rooms[room]) rooms[room] = { users: [] };
            if (!rooms[room].users.includes(socket.username)) rooms[room].users.push(socket.username);
            socket.currentRoom = room;
            socket.join(room);
            socket.emit('login success', { room, username: socket.username });
            socket.to(room).emit('peer joined', { username: socket.username, socketId: socket.id });
            emitRooms();
        });

        // Relais de la clé de salon chiffrée pour le nouvel arrivant (E2E, opaque pour le serveur)
        socket.on('room key exchange', (data) => {
            const { toSocketId, encryptedKey, room } = data || {};
            if (typeof toSocketId !== 'string' || typeof encryptedKey !== 'string' || typeof room !== 'string') return;
            nsp.to(toSocketId).emit('room key exchange', { encryptedKey, room, from: socket.username });
        });

        socket.on('request public key', (data, cb) => {
            const username = data && typeof data.username === 'string' ? data.username : '';
            const users = loadUsers();
            const user = users[username.toLowerCase()];
            if (typeof cb === 'function') cb(user ? user.publicKey : null);
        });

        // Message chiffré : le serveur relaie sans jamais voir le texte en clair
        socket.on('chat message', (data) => {
            if (socket.currentRoom && data) {
                nsp.to(socket.currentRoom).emit('chat message', {
                    user: socket.username,
                    ciphertext: data.ciphertext,
                    iv: data.iv,
                    image: data.image || null
                });
            }
        });

        socket.on('disconnect', () => {
            const r = socket.currentRoom;
            if (r && rooms[r]) {
                rooms[r].users = rooms[r].users.filter(u => u !== socket.username);
                emitRooms();
            }
            if (socketsByUsername[socket.username] === socket.id) delete socketsByUsername[socket.username];
        });
    });

    console.log('[newchat] module chargé, disponible sur /newchat');
};
