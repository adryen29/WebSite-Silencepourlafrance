// Outils communs aux jeux multijoueurs
const $ = id => document.getElementById(id);

// Demande un pseudo puis rejoint le jeu ; rejoint tout seul après une coupure
function rejoindre(path) {
    const socket = io(path);
    let nom = null;
    $('nom').value = localStorage.getItem('user') || '';
    function go() {
        nom = $('nom').value.trim();
        if (!nom) return;
        localStorage.setItem('user', nom);
        $('login').style.display = 'none';
        $('jeu').style.display = 'flex';
        socket.emit('jouer', nom);
    }
    $('go').onclick = go;
    $('nom').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); go(); } };
    socket.on('connect', () => { if (nom) socket.emit('jouer', nom); });
    socket.on('disconnect', () => { if (nom) $('status').textContent = 'Connexion perdue, reconnexion...'; });
    socket.on('plein', () => { $('status').textContent = 'La partie est pleine, réessaie plus tard.'; });
    return socket;
}

// Duel : attente, revanche et départ de l'adversaire. afficher(etat) dessine le jeu.
function duel(path, afficher) {
    const socket = rejoindre(path);
    let etat = null;
    const again = $('again');
    function offer(text) { again.textContent = text; again.style.display = 'block'; }
    again.onclick = () => {
        again.style.display = 'none';
        if (etat) { socket.emit('revanche'); $('status').textContent = "En attente de l'adversaire..."; }
        else socket.emit('jouer', $('nom').value.trim());
    };
    socket.on('attente', () => { again.style.display = 'none'; $('status').textContent = "Recherche d'un adversaire..."; });
    socket.on('etat', e => {
        etat = e;
        again.style.display = 'none';
        afficher(e);
        if (e.gagnant === null) return;
        $('status').textContent = e.gagnant === 'nul' ? 'Match nul !' : e.gagnant === e.moi ? 'Gagné ! 🎉' : 'Perdu !';
        offer('Revanche');
    });
    socket.on('revanche demandee', () => { $('status').textContent = "L'adversaire veut une revanche !"; });
    socket.on('adversaire parti', () => { etat = null; $('status').textContent = "L'adversaire est parti."; offer('Nouvelle partie'); });
    socket.on('disconnect', () => { etat = null; });
    return socket;
}

// Liste de joueurs : lignes = [{ texte, couleur, gras }]
function listeJoueurs(lignes) {
    $('joueurs').replaceChildren(...lignes.map(l => {
        const d = document.createElement('div');
        d.textContent = l.texte;
        if (l.couleur) d.style.color = l.couleur;
        if (l.gras) d.style.fontWeight = 'bold';
        return d;
    }));
}
