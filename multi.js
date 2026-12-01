/**
 * Jeux multijoueurs. Chaque jeu a son propre espace Socket.IO et le serveur
 * décide de tout : les navigateurs n'envoient que des intentions.
 */
const cleanName = n => (typeof n === 'string' && n.trim().slice(0, 20)) || 'Anonyme';
const pick = list => list[Math.floor(Math.random() * list.length)];

/* ---------- Duels : deux joueurs mis en relation ---------- */
function duel(io, path, rules) {
    const nsp = io.of(path);
    let waiting = null;

    const send = game => game.players.forEach((s, i) => s.emit('etat', {
        moi: i, noms: game.players.map(p => p.nom), gagnant: game.winner, ...rules.view(game, i)
    }));
    function round(game) {
        game.winner = null; // 0 ou 1 = joueur, 'nul' = égalité
        game.votes = new Set();
        rules.start(game);
        send(game);
    }

    nsp.on('connection', (socket) => {
        socket.on('jouer', (nom) => {
            if (socket.game || waiting === socket) return;
            socket.nom = cleanName(nom);
            if (waiting && waiting.connected) {
                const game = { players: [waiting, socket] };
                waiting = null;
                game.players.forEach(s => { s.game = game; });
                round(game);
            } else {
                waiting = socket;
                socket.emit('attente');
            }
        });
        socket.on('coup', (value) => {
            const game = socket.game;
            if (!game || game.winner !== null) return;
            if (rules.move(game, game.players.indexOf(socket), value)) send(game);
        });
        socket.on('revanche', () => {
            const game = socket.game;
            if (!game || game.winner === null) return;
            game.votes.add(socket.id);
            if (game.votes.size === 2) {
                game.players.reverse();
                round(game);
            } else game.players.filter(s => s !== socket).forEach(s => s.emit('revanche demandee'));
        });
        socket.on('disconnect', () => {
            if (waiting === socket) waiting = null;
            const game = socket.game;
            if (!game) return;
            game.players.forEach(s => { s.game = null; });
            game.players.filter(s => s !== socket).forEach(s => s.emit('adversaire parti'));
        });
    });
}

const SIZE = 13;
const cinqAlignes = {
    start(g) { g.board = Array(SIZE * SIZE).fill(-1); g.turn = 0; g.line = null; g.last = null; },
    view: g => ({ plateau: g.board, tour: g.turn, ligne: g.line, dernier: g.last }),
    move(g, me, i) {
        if (g.turn !== me || !Number.isInteger(i) || i < 0 || i >= g.board.length || g.board[i] !== -1) return false;
        g.board[i] = me;
        g.last = i;
        const x = i % SIZE, y = Math.floor(i / SIZE);
        for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
            const line = [i];
            for (const sign of [1, -1]) {
                for (let k = 1; ; k++) {
                    const a = x + dx * k * sign, b = y + dy * k * sign;
                    if (a < 0 || b < 0 || a >= SIZE || b >= SIZE || g.board[b * SIZE + a] !== me) break;
                    line.push(b * SIZE + a);
                }
            }
            if (line.length >= 5) { g.line = line; g.winner = me; return true; }
        }
        if (g.board.every(c => c !== -1)) g.winner = 'nul';
        else g.turn = 1 - me;
        return true;
    }
};

const BEATS = { pierre: 'ciseaux', feuille: 'pierre', ciseaux: 'feuille' };
const pierreFeuille = {
    start(g) { g.scores = [0, 0]; g.choices = [null, null]; g.last = null; },
    // Le choix adverse reste secret tant que les deux n'ont pas joué
    view: (g, i) => ({ scores: g.scores, choix: g.choices[i], adversairePret: g.choices[1 - i] !== null, dernier: g.last }),
    move(g, me, value) {
        if (typeof value !== 'string' || !Object.hasOwn(BEATS, value) || g.choices[me] !== null) return false;
        g.choices[me] = value;
        const [a, b] = g.choices;
        if (a && b) {
            g.last = [a, b];
            if (BEATS[a] === b) g.scores[0]++;
            else if (BEATS[b] === a) g.scores[1]++;
            g.choices = [null, null];
            if (g.scores.includes(3)) g.winner = g.scores.indexOf(3);
        }
        return true;
    }
};

/* ---------- Bataille de couleurs : peindre le plus de cases ---------- */
function couleurs(io) {
    const W = 24, H = 16, MAX = 12, ROUND = 45, PAUSE = 8, TICK = 125;
    const DIRS = { haut: [0, -1], bas: [0, 1], gauche: [-1, 0], droite: [1, 0] };
    const nsp = io.of('/couleurs');
    const players = new Map();
    let cells, bonus, phase, left, timer = null;

    const free = () => ({ x: Math.floor(Math.random() * W), y: Math.floor(Math.random() * H) });
    function newRound() {
        cells = Array(W * H).fill(0);
        bonus = null;
        phase = 'jeu';
        left = ROUND * 1000;
        for (const p of players.values()) { Object.assign(p, free(), { dir: null }); cells[p.y * W + p.x] = p.slot; }
    }
    function tick() {
        left -= TICK;
        if (phase === 'jeu') {
            if (!bonus && Math.random() < 0.02) bonus = free();
            for (const p of players.values()) {
                if (!p.dir) continue;
                p.x = Math.max(0, Math.min(W - 1, p.x + p.dir[0]));
                p.y = Math.max(0, Math.min(H - 1, p.y + p.dir[1]));
                cells[p.y * W + p.x] = p.slot;
                if (bonus && bonus.x === p.x && bonus.y === p.y) {
                    for (let y = Math.max(0, p.y - 2); y <= Math.min(H - 1, p.y + 2); y++)
                        for (let x = Math.max(0, p.x - 2); x <= Math.min(W - 1, p.x + 2); x++) cells[y * W + x] = p.slot;
                    bonus = null;
                }
            }
            if (left <= 0) { phase = 'fin'; left = PAUSE * 1000; }
        } else if (left <= 0) newRound();
        const counts = {};
        for (const c of cells) counts[c] = (counts[c] || 0) + 1;
        nsp.to('jeu').emit('etat', {
            cells, bonus, phase, temps: Math.ceil(left / 1000),
            joueurs: [...players].map(([id, p]) => ({ id, nom: p.nom, slot: p.slot, x: p.x, y: p.y, score: counts[p.slot] || 0 }))
        });
    }

    nsp.on('connection', (socket) => {
        socket.on('jouer', (nom) => {
            if (players.has(socket.id)) return;
            if (players.size >= MAX) return socket.emit('plein');
            const used = new Set([...players.values()].map(p => p.slot));
            let slot = 1;
            while (used.has(slot)) slot++;
            players.set(socket.id, { nom: cleanName(nom), slot, dir: null, ...free() });
            socket.join('jeu');
            if (!timer) { newRound(); timer = setInterval(tick, TICK); }
        });
        socket.on('dir', (d) => {
            const p = players.get(socket.id);
            if (p && typeof d === 'string' && Object.hasOwn(DIRS, d)) p.dir = DIRS[d];
        });
        socket.on('disconnect', () => {
            const p = players.get(socket.id);
            if (!p) return;
            players.delete(socket.id);
            cells = cells.map(c => c === p.slot ? 0 : c);
            if (!players.size) { clearInterval(timer); timer = null; }
        });
    });
}

/* ---------- Dessin mystère : un dessine, les autres devinent ---------- */
const MOTS = ['maison', 'chat', 'vélo', 'soleil', 'arbre', 'voiture', 'poisson', 'fusée', 'pizza', 'guitare', 'chapeau', 'bateau',
    'fleur', 'montagne', 'fantôme', 'robot', 'lunettes', 'parapluie', 'avion', 'gâteau', 'escargot', 'clé', 'téléphone', 'couronne',
    'serpent', 'nuage', 'étoile', 'ballon', 'château', 'banane', 'lune', 'ordinateur', 'chaussure', 'papillon', 'train', 'dragon',
    'pomme', 'lampe', 'tortue', 'fromage', 'cactus', 'glace', 'épée', 'pingouin', 'requin', 'éléphant', 'girafe', 'bougie',
    'ciseaux', 'horloge', 'pirate', 'sorcière', 'volcan', 'araignée', 'marteau', 'trésor', 'igloo', 'champignon', 'tambour', 'cerise'];
function dessin(io) {
    const MAX = 12, ROUND = 75, PAUSE = 6;
    const nsp = io.of('/dessin');
    const players = new Map(); // l'ordre d'arrivée donne l'ordre des tours
    const norm = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
    let phase = 'attente', drawer = null, word = null, strokes = [], found = new Set(), endAt = 0, timer = null;

    function sendState() {
        for (const [id, p] of players) p.socket.emit('etat', {
            phase, dessinateur: drawer, moi: id, temps: Math.max(0, Math.ceil((endAt - Date.now()) / 1000)),
            mot: word && (id === drawer || phase === 'fin' || found.has(id) ? word : word.replace(/./g, '_')),
            joueurs: [...players].map(([pid, q]) => ({ id: pid, nom: q.nom, score: q.score, trouve: found.has(pid) }))
        });
    }
    function info(text) { nsp.to('jeu').emit('message', { info: true, text }); }
    function next() {
        clearTimeout(timer);
        strokes = [];
        found = new Set();
        nsp.to('jeu').emit('effacer');
        if (players.size < 2) { phase = 'attente'; drawer = null; word = null; return sendState(); }
        const ids = [...players.keys()];
        drawer = ids[(ids.indexOf(drawer) + 1) % ids.length];
        word = pick(MOTS.filter(m => m !== word));
        phase = 'jeu';
        endAt = Date.now() + ROUND * 1000;
        timer = setTimeout(finish, ROUND * 1000);
        info('Au tour de ' + players.get(drawer).nom + ' de dessiner !');
        sendState();
    }
    function finish() {
        clearTimeout(timer);
        phase = 'fin';
        endAt = Date.now() + PAUSE * 1000;
        info('Le mot était : ' + word);
        timer = setTimeout(next, PAUSE * 1000);
        sendState();
    }

    nsp.on('connection', (socket) => {
        let budget = 0, windowStart = 0, lastGuess = 0;
        socket.on('jouer', (nom) => {
            if (players.has(socket.id)) return;
            if (players.size >= MAX) return socket.emit('plein');
            players.set(socket.id, { socket, nom: cleanName(nom), score: 0 });
            socket.join('jeu');
            socket.emit('traits', strokes);
            info(players.get(socket.id).nom + ' arrive');
            if (phase === 'attente') next(); else sendState();
        });
        socket.on('trait', (t) => {
            if (phase !== 'jeu' || socket.id !== drawer || !Array.isArray(t) || t.length !== 6) return;
            if (!t.every(Number.isFinite) || t.slice(0, 4).some(v => v < 0 || v > 1)) return;
            if (![0, 1, 2, 3, 4, 5, 6].includes(t[4]) || ![4, 10, 24].includes(t[5])) return;
            const now = Date.now();
            if (now - windowStart > 1000) { windowStart = now; budget = 0; }
            if (++budget > 200 || strokes.length >= 6000) return;
            strokes.push(t);
            socket.to('jeu').emit('trait', t);
        });
        socket.on('effacer', () => {
            if (phase !== 'jeu' || socket.id !== drawer) return;
            strokes = [];
            nsp.to('jeu').emit('effacer');
        });
        socket.on('essai', (text) => {
            const p = players.get(socket.id);
            if (!p || typeof text !== 'string' || Date.now() - lastGuess < 300) return;
            text = text.trim().slice(0, 60);
            // Ceux qui connaissent le mot ne peuvent pas le souffler
            if (!text || (phase === 'jeu' && (socket.id === drawer || found.has(socket.id)))) return;
            lastGuess = Date.now();
            if (phase === 'jeu' && norm(text) === norm(word)) {
                p.score += Math.max(3, 10 - 2 * found.size);
                found.add(socket.id);
                players.get(drawer).score += 4;
                info(p.nom + ' a trouvé !');
                return found.size >= players.size - 1 ? finish() : sendState();
            }
            nsp.to('jeu').emit('message', { nom: p.nom, text });
        });
        socket.on('disconnect', () => {
            if (!players.has(socket.id)) return;
            info(players.get(socket.id).nom + ' est parti');
            const wasDrawer = socket.id === drawer;
            const ids = [...players.keys()];
            // Garde la rotation : le suivant après le dessinateur parti jouera
            if (wasDrawer) drawer = ids[(ids.indexOf(socket.id) - 1 + ids.length) % ids.length];
            players.delete(socket.id);
            found.delete(socket.id);
            if (players.size < 2 || (wasDrawer && phase === 'jeu')) next();
            else if (phase === 'jeu' && found.size >= players.size - 1) finish();
            else sendState();
        });
    });
}

/* ---------- Course de frappe ---------- */
const PHRASES = [
    'le petit robot rouge traverse la ville en cherchant une prise pour se recharger',
    'un chat tranquille observe la pluie tomber derriere la grande fenetre du salon',
    'chaque matin le boulanger prepare des croissants chauds pour tout le quartier',
    'la fusee decolle dans un bruit immense et disparait derriere les nuages gris',
    'mon voisin joue de la guitare trop fort mais il faut avouer qu il joue bien',
    'sous la montagne dort un dragon qui collectionne des chaussettes depareillees',
    'le dernier train de la nuit transporte surtout des reveurs et des etudiants',
    'il suffit parfois d une bonne blague pour transformer une journee ordinaire'
];
function frappe(io) {
    const MAX = 12, COUNTDOWN = 5, LIMIT = 60, PAUSE = 8, MAX_CPS = 20;
    const nsp = io.of('/frappe');
    const players = new Map();
    let phase = 'attente', phrase = '', startAt = 0, endAt = 0, rank = 0, timer = null;

    function send() {
        nsp.to('jeu').emit('etat', {
            phase, phrase: phase === 'attente' ? '' : phrase, temps: Math.max(0, Math.ceil((endAt - Date.now()) / 1000)),
            joueurs: [...players].map(([id, p]) => ({ id, nom: p.nom, pos: p.pos, place: p.place, vitesse: p.speed, victoires: p.wins, attend: p.waits }))
        });
    }
    const later = (fn, s) => { clearTimeout(timer); endAt = Date.now() + s * 1000; timer = setTimeout(fn, s * 1000); };
    function prepare() {
        clearTimeout(timer);
        if (players.size < 2) { phase = 'attente'; return send(); }
        phrase = pick(PHRASES.filter(p => p !== phrase));
        rank = 0;
        for (const p of players.values()) Object.assign(p, { pos: 0, place: 0, speed: 0, waits: false });
        phase = 'depart';
        later(() => { phase = 'course'; startAt = Date.now(); later(finish, LIMIT); send(); }, COUNTDOWN);
        send();
    }
    function finish() { phase = 'fin'; later(prepare, PAUSE); send(); }
    const allDone = () => [...players.values()].every(p => p.place || p.waits);

    nsp.on('connection', (socket) => {
        socket.on('jouer', (nom) => {
            if (players.has(socket.id)) return;
            if (players.size >= MAX) return socket.emit('plein');
            players.set(socket.id, { nom: cleanName(nom), pos: 0, place: 0, speed: 0, wins: 0, waits: phase === 'course' || phase === 'fin' });
            socket.join('jeu');
            if (phase === 'attente') prepare(); else send();
        });
        socket.on('texte', (text) => {
            const p = players.get(socket.id);
            if (!p || phase !== 'course' || p.place || p.waits || typeof text !== 'string' || text.length > phrase.length) return;
            const seconds = (Date.now() - startAt) / 1000;
            if (!phrase.startsWith(text) || text.length > 5 + seconds * MAX_CPS) return;
            p.pos = text.length;
            if (p.pos === phrase.length) {
                p.place = ++rank;
                p.speed = Math.round(phrase.length / 5 / (seconds / 60));
                if (p.place === 1) p.wins++;
                if (allDone()) return finish();
            }
            send();
        });
        socket.on('disconnect', () => {
            if (!players.delete(socket.id)) return;
            if (players.size < 2) prepare();
            else if (phase === 'course' && allDone()) finish();
            else send();
        });
    });
}

module.exports = function setupMulti(io) {
    duel(io, '/cinq', cinqAlignes);
    duel(io, '/pfc', pierreFeuille);
    couleurs(io);
    dessin(io);
    frappe(io);
};
