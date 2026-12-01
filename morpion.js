/**
 * Morpion en ligne : met les joueurs en relation deux par deux.
 * Le serveur garde le plateau et vérifie chaque coup.
 */
const LINES = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];

module.exports = function setupMorpion(io) {
    const nsp = io.of('/morpion');
    let waiting = null;

    function send(game) {
        game.players.forEach((s, i) => s.emit('etat', {
            plateau: game.board, moi: i === 0 ? 'X' : 'O', tour: game.turn,
            gagnant: game.winner, ligne: game.line, noms: game.players.map(p => p.nom)
        }));
    }

    function newRound(game) {
        game.board = Array(9).fill(null);
        game.turn = 'X';
        game.winner = null;
        game.line = null;
        game.votes = new Set();
        send(game);
    }

    function leave(socket) {
        if (waiting === socket) waiting = null;
        const game = socket.game;
        if (!game) return;
        game.players.forEach(s => { s.game = null; });
        game.players.filter(s => s !== socket).forEach(s => s.emit('adversaire parti'));
    }

    nsp.on('connection', (socket) => {
        socket.on('jouer', (nom) => {
            if (socket.game || waiting === socket) return;
            socket.nom = (typeof nom === 'string' && nom.trim().slice(0, 20)) || 'Anonyme';
            if (waiting && waiting.connected) {
                const game = { players: [waiting, socket] };
                waiting = null;
                game.players.forEach(s => { s.game = game; });
                newRound(game);
            } else {
                waiting = socket;
                socket.emit('attente');
            }
        });

        socket.on('coup', (i) => {
            const game = socket.game;
            if (!game || game.winner || !Number.isInteger(i) || i < 0 || i > 8 || game.board[i]) return;
            const mark = game.players[0] === socket ? 'X' : 'O';
            if (game.turn !== mark) return;
            game.board[i] = mark;
            game.line = LINES.find(l => l.every(c => game.board[c] === mark)) || null;
            if (game.line) game.winner = mark;
            else if (game.board.every(Boolean)) game.winner = 'nul';
            else game.turn = mark === 'X' ? 'O' : 'X';
            send(game);
        });

        socket.on('revanche', () => {
            const game = socket.game;
            if (!game || !game.winner) return;
            game.votes.add(socket.id);
            if (game.votes.size === 2) {
                game.players.reverse(); // chacun commence à son tour
                newRound(game);
            } else {
                game.players.filter(s => s !== socket).forEach(s => s.emit('revanche demandee'));
            }
        });

        socket.on('disconnect', () => leave(socket));
    });
};
