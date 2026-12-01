const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 5e6 });
require('./morpion.js')(io);
require('./multi.js')(io);

// NewChat (avec comptes) est désactivé : on renvoie vers le chat sans compte
app.use('/newchat', (req, res) => res.redirect('/'));

app.use(express.static(path.join(__dirname, 'public')));

app.use('/birthdayapp', express.static(path.join(__dirname, 'birthdayapp')));
// --- ROUTES ---
app.get('/list', (req, res) => res.sendFile(path.join(__dirname, 'public', 'list.html')));
app.get('/api/games', (req, res) => {
    try {
        const files = fs.readdirSync(path.join(__dirname, 'public'));
        const games = files.filter(f => {
            const match = f.match(/^diapo(\d+)\.html$/);
            return match !== null;
        })
        .map(f => {
            const id = f.replace('diapo', '').replace('.html', '');
            const html = fs.readFileSync(path.join(__dirname, 'public', f), 'utf8');
            const title = (html.match(/<title>([^<]*)<\/title>/i) || [])[1];
            return { id: id, url: f.replace('.html', ''), filename: f, title: title || 'Jeu ' + id, mode: /<meta name="jeu" content="multi">/i.test(html) ? 'multi' : 'solo' };
        })
        .sort((a, b) => parseInt(a.id) - parseInt(b.id));
        res.json(games);
    } catch (err) { res.status(500).json({ error: "Erreur" }); }
});
app.get('/diapo:id', (req, res) => {
    const filePath = path.join(__dirname, 'public', `diapo${req.params.id}.html`);
    if (fs.existsSync(filePath)) res.sendFile(filePath);
    else res.status(404).send("Module introuvable.");
});

// --- LOGIQUE SOCKET ---
let rooms = Object.assign(Object.create(null), { 'global': { host: null, users: [], players: {} } });
let gamePlayers = {}; 
let highScores = []; 

// Data spécifique pour Diapo2
let d2Players = {};
let globalPointerTarget = null; 

// Force un texte court : le client n'est jamais une source fiable
function cleanText(value, max) {
    return typeof value === 'string' ? value.trim().slice(0, max) : '';
}
function cleanImage(value) {
    return typeof value === 'string' && /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(value) ? value : null;
}

function emitRooms() {
    const list = Object.keys(rooms).map(n => ({
        name: n, userCount: rooms[n].users.length, isGlobal: n === 'global'
    }));
    io.emit('room list', list);
}

// Fonction utilitaire pour donner un powerup aléatoire
function giveRandomPowerup(socketId) {
    const powers = ['freeze', 'adware', 'nocooldown', 'reflectance', 'flashbang', 'halftime', 'pointer'];
    const randomPower = powers[Math.floor(Math.random() * powers.length)];
    io.to(socketId).emit('give powerup', randomPower);
}

// Power Up automatique toutes les 4 minutes (240000 ms)
setInterval(() => {
    for (let id in d2Players) {
        giveRandomPowerup(id);
    }
}, 240000);

io.on('connection', (socket) => {
    emitRooms();

    socket.on('check login', (data) => {
        const username = cleanText(data && data.username, 20);
        const room = cleanText(data && data.room, 30);
        if (!username || !room) return;
        if (!rooms[room]) rooms[room] = { host: socket.id, users: [], players: {} };
        if (!rooms[room].users.includes(username)) rooms[room].users.push(username);
        socket.username = username;
        socket.currentRoom = room;
        socket.join(room);
        socket.emit('login success', { room: room, username: username });
        emitRooms();
    });

    socket.on('start game', (name) => {
        const playerName = cleanText(name, 20) || "Anonyme";
        gamePlayers[socket.id] = { 
            x: Math.random()*600+100, y: Math.random()*400+100, 
            angle: 0, color: `hsl(${Math.random()*360},70%,50%)`, 
            id: socket.id, score: 0, name: playerName, alive: true, protected: true
        };
        setTimeout(() => { if(gamePlayers[socket.id]) gamePlayers[socket.id].protected = false; io.emit('state', gamePlayers); }, 2000);
        io.emit('state', gamePlayers);
        io.emit('highscores', highScores);
    });

    // --- LOGIQUE DIAPO 2 ---
    socket.on('join d2', (name) => {
        d2Players[socket.id] = { 
            id: socket.id, 
            name: cleanText(name, 20) || "Anonyme",
            hits: 0, 
            diffuseSuccess: 0, 
            diffuseFail: 0, 
            attacking: false, 
            isUnderAttack: false,
            attackQueue: [] 
        };
        io.emit('update d2', d2Players);
    });

    socket.on('d2 attack', (targetId) => {
        if(d2Players[socket.id] && d2Players[targetId]) {
            let finalTarget = globalPointerTarget && d2Players[globalPointerTarget] ? globalPointerTarget : targetId;
            
            if(socket.id !== finalTarget) {
                d2Players[finalTarget].attackQueue.push({
                    attackerId: socket.id,
                    duration: 10000
                });
                d2Players[finalTarget].isUnderAttack = true;
                io.to(finalTarget).emit('new attack in queue', d2Players[finalTarget].attackQueue);
                io.emit('update d2', d2Players);
            }
        }
    });

    socket.on('d2 use powerup', (data) => {
        if (data.type === 'pointer') {
            globalPointerTarget = data.targetId;
            io.emit('pointer alert', d2Players[data.targetId] ? d2Players[data.targetId].name : "quelqu'un");
            setTimeout(() => { globalPointerTarget = null; }, 10000);
        } else {
            io.to(data.targetId).emit('receive powerup', { type: data.type, attackerId: socket.id });
        }
    });

    // Nouveau : Gère la demande automatique ou suite à un hit venant du client
    socket.on('request powerup auto', () => {
        if(d2Players[socket.id]) giveRandomPowerup(socket.id);
    });

    socket.on('request powerup hit', () => {
        // La probabilité 1/4 est gérée côté client comme demandé, mais on peut la doubler ici par sécurité
        if(d2Players[socket.id]) giveRandomPowerup(socket.id);
    });

    socket.on('d2 attack success', (attackerId) => {
        if(d2Players[attackerId]) {
            d2Players[attackerId].hits++;
            
            // 1 chance sur 4 de donner un power up à l'attaquant lors d'un hit réussi
            if (Math.random() < 0.25) {
                giveRandomPowerup(attackerId);
            }
        }
        
        if(d2Players[socket.id]) {
            d2Players[socket.id].diffuseFail++;
            d2Players[socket.id].attackQueue.shift();
            d2Players[socket.id].isUnderAttack = d2Players[socket.id].attackQueue.length > 0;
            io.to(socket.id).emit('new attack in queue', d2Players[socket.id].attackQueue);
        }
        
        try {
            const soundDir = path.join(__dirname, 'public', 'Sounds');
            if(fs.existsSync(soundDir)) {
                const sounds = fs.readdirSync(soundDir);
                if(sounds.length > 0) {
                    const randomSound = sounds[Math.floor(Math.random() * sounds.length)];
                    io.to(socket.id).emit('play sound', `/Sounds/${randomSound}`);
                }
            }
        } catch(e) {}
        io.emit('update d2', d2Players);
    });

    socket.on('d2 diffuse success', () => {
        if(d2Players[socket.id]) {
            d2Players[socket.id].diffuseSuccess++;
            d2Players[socket.id].attackQueue.shift();
            d2Players[socket.id].isUnderAttack = d2Players[socket.id].attackQueue.length > 0;
            io.to(socket.id).emit('new attack in queue', d2Players[socket.id].attackQueue);
        }
        io.emit('update d2', d2Players);
    });

    // --- LOGIQUE GENERALE ---
    socket.on('move', (d) => {
        const p = gamePlayers[socket.id];
        if(p && p.alive) {
            let newX = p.x + d.x;
            let newY = p.y + d.y;
            if(newX >= 0 && newX <= 780) p.x = newX;
            if(newY >= 0 && newY <= 580) p.y = newY;
            p.angle = d.angle;
            io.emit('state', gamePlayers);
        }
    });

    socket.on('shoot', (d) => {
        const p = gamePlayers[socket.id];
        if(p && p.alive && !p.protected) {
            io.emit('bullet', { x: d.x, y: d.y, angle: d.angle, owner: socket.id });
        }
    });

    socket.on('hit', (data) => {
        const victim = gamePlayers[data.victimId];
        const shooter = gamePlayers[data.shooterId];
        if(victim && victim.alive && !victim.protected && shooter) {
            victim.alive = false;
            shooter.score += 1;

            if (Math.random() < 0.25) {
                giveRandomPowerup(data.shooterId);
            }

            let found = highScores.find(h => h.name === shooter.name);
            if(found) { if(shooter.score > found.score) found.score = shooter.score; }
            else { highScores.push({name: shooter.name, score: shooter.score}); }
            highScores.sort((a,b) => b.score - a.score);
            highScores = highScores.slice(0, 5);
            io.emit('state', gamePlayers);
            io.emit('highscores', highScores);
            setTimeout(() => {
                if(gamePlayers[data.victimId]) {
                    gamePlayers[data.victimId].alive = true;
                    gamePlayers[data.victimId].protected = true;
                    gamePlayers[data.victimId].x = Math.random()*600+100;
                    gamePlayers[data.victimId].y = Math.random()*400+100;
                    io.emit('state', gamePlayers);
                    setTimeout(() => {
                        if(gamePlayers[data.victimId]) {
                            gamePlayers[data.victimId].protected = false;
                            io.emit('state', gamePlayers);
                        }
                    }, 2000);
                }
            }, 3000);
        }
    });

    socket.on('chat message', (data) => {
        if (socket.currentRoom && data) {
            const text = cleanText(data.text, 2000);
            const image = cleanImage(data.image);
            if (!text && !image) return;
            io.to(socket.currentRoom).emit('chat message', {
                user: socket.username, text, image
            });
        }
    });

    socket.on('disconnect', () => {
        const r = socket.currentRoom;
        if (r && rooms[r]) {
            rooms[r].users = rooms[r].users.filter(u => u !== socket.username);
            emitRooms();
        }
        delete gamePlayers[socket.id];
        delete d2Players[socket.id];
        io.emit('state', gamePlayers);
        io.emit('update d2', d2Players);
    });
});

server.listen(process.env.PORT || 3000);
