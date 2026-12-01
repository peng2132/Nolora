/*
 * Français. Même structure que en.js : mêmes clés, mêmes formes, même HTML dans les chaînes.
 * Les [[liens]] de `bodies` utilisent les titres de `notebook.names`.
 * Les espaces avant « : ; ? ! » et à l’intérieur des guillemets sont insécables (U+00A0).
 */
const fence = '```';

export default {
  // Textes de la page, indexés par les attributs data-i18n d’index.html.
  page: {
    'meta.title': 'Nolora · Chaque note est une étoile',
    'meta.description': 'Nolora est une application de notes Markdown hors ligne pour ordinateur. Reliez vos idées en constellations et gardez chaque note en simple fichier .md sur votre disque.',
    'a11y.skip': 'Aller au contenu',
    'nav.stars': 'Carte du ciel',
    'nav.write': 'Écriture',
    'nav.search': 'Recherche',
    'nav.local': 'En local',
    'nav.download': 'Télécharger',

    'hero.kicker': 'Notes Markdown hors ligne · macOS · Windows · Linux',
    'hero.title': 'Chaque note<br>est une <em>étoile</em>.',
    'hero.lede': 'Reliez vos idées en constellations. Chaque note est un simple fichier <code>.md</code> sur votre disque. Hors ligne, sans compte.',
    'hero.cta': 'Télécharger gratuitement',
    'hero.try': 'Voir une bibliothèque d’exemple ↓',
    'hero.scroll': 'Faire défiler',

    'stars.kicker': 'Carte du ciel',
    'stars.title': 'Écrivez un lien, allumez une constellation.',
    'stars.body': 'Tapez <kbd>[[</kbd> pour lier une note ; les rétroliens se font tout seuls. La note la plus liée brille en or.',

    'write.kicker': 'Écriture',
    'write.title': 'Écrivez en Markdown, lisez une page soignée.',
    'write.body': 'Ouvrez une note à gauche pour voir le rendu des canevas, cartes mentales et formules. <kbd>⌘E</kbd> affiche la source.',
    'write.window': 'Bibliothèque d’exemple Nolora',

    'search.kicker': 'Recherche',
    'search.title': '<span class="line">Tapez <kbd class="kbd-display">⌘K</kbd>.</span><span class="line">Tout gravite vers vous.</span>',
    'search.body': 'Titres, étiquettes et texte d’un seul coup, sans quitter votre machine.',
    'search.label': 'Démo de recherche',
    'search.placeholder': 'Rechercher dans les notes…',
    'search.scope': 'Portée de la recherche',
    'search.all': 'Tout',
    'search.titleScope': 'Titres',
    'search.tagScope': 'Étiquettes',
    'search.bodyScope': 'Texte',

    'local.kicker': 'En local',
    'local.title': 'Vos notes vivent sur votre disque.',
    'local.body': 'De simples fichiers <code>.md</code> que tout éditeur sait ouvrir. Ni compte ni pistage.',
    'local.finderLabel': 'La bibliothèque sur le disque',
    'local.vault': 'Notes',
    'local.colName': 'Nom',
    'local.colDate': 'Modifié le',
    'local.colSize': 'Taille',
    'local.files': '<li class="fi-row is-folder" style="--depth:0"><span class="fi-name">Journal</span><span class="fi-date">Aujourd’hui 21:40</span><span class="fi-size">—</span></li><li class="fi-row is-md" style="--depth:1"><span class="fi-name">2026-11-29.md</span><span class="fi-date">Aujourd’hui 21:40</span><span class="fi-size">1,2 Ko</span></li><li class="fi-row is-folder" style="--depth:0"><span class="fi-name">Voyages</span><span class="fi-date">Hier 18:12</span><span class="fi-size">—</span></li><li class="fi-row is-md is-selected" style="--depth:1"><span class="fi-name">Sortie astro.md</span><span class="fi-date">Hier 18:12</span><span class="fi-size">2,4 Ko</span></li><li class="fi-row is-md" style="--depth:1"><span class="fi-name">Sites à ciel noir.md</span><span class="fi-date">27 nov. 2026</span><span class="fi-size">0,9 Ko</span></li><li class="fi-row is-folder" style="--depth:0"><span class="fi-name">Lecture</span><span class="fi-date">25 nov. 2026</span><span class="fi-size">—</span></li><li class="fi-row is-md" style="--depth:1"><span class="fi-name">Lentille gravitationnelle.md</span><span class="fi-date">25 nov. 2026</span><span class="fi-size">3,1 Ko</span></li>',
    'local.summary': '4 notes, 7,6 Ko au total · que du texte brut',
    'local.l1t': 'Historique des versions',
    'local.l1': 'Comparez ligne à ligne, restaurez en un clic.',
    'local.l2t': 'Sauvegardes programmées',
    'local.l2': 'Un ZIP chaque jour ou chaque semaine.',
    'local.l3t': 'Gestion des conflits',
    'local.l3': 'Si un fichier change ailleurs, vous choisissez la version à garder.',

    'catalog.kicker': 'Catalogue',
    'catalog.title': 'Et tout le reste.',
    'cat.1t': 'Onglets',
    'cat.1': 'Épingler, réordonner, rouvrir',
    'cat.2t': 'Notes du jour',
    'cat.2': 'Aujourd’hui en un raccourci',
    'cat.3t': 'Vues de données',
    'cat.3': 'Tableau, kanban, calendrier, galerie',
    'cat.4t': 'Canevas et cartes mentales',
    'cat.4': 'Stylo, formes, connecteurs',
    'cat.5t': 'Coller et convertir',
    'cat.5': 'Pages web et Word en Markdown',
    'cat.6t': 'Pièces jointes',
    'cat.6': 'Glisser-déposer, ou hébergeur d’images',
    'cat.7t': 'Plan et rétroliens',
    'cat.7': 'Le tout dans le panneau latéral',
    'cat.8t': 'Sept langues',
    'cat.8': '中&nbsp;· 繁&nbsp;· EN&nbsp;· 日&nbsp;· FR&nbsp;· ES&nbsp;· DE',

    'dl.title': 'Commencez par votre <em>première étoile</em>.',
    'dl.body': 'Téléchargez gratuitement, ouvrez un dossier, écrivez votre première note.',
    'dl.fine': 'v0.1.3 · <a href="https://github.com/peng2132/Nolora/releases" target="_blank" rel="noopener">GitHub Releases</a>',
    'foot.privacy': 'Aucune donnée personnelle collectée. Vos notes restent dans le dossier de votre choix.',
  },

  // Textes générés par les scripts de la page.
  ui: {
    languageMenu: 'Langue',
    cardLinked: n => `Liée à <b>${n}</b> note${n > 1 ? 's' : ''}`,
    searchEmpty: 'Aucune note ne correspond. Essayez un autre mot ou une autre portée.',
    searchDemo: 'étoile',
  },

  // La constellation et la démo ⌘K. Même ordre dans toutes les langues ; l’index 0 est l’étoile dorée.
  notes: [
    { title: 'Accueil', path: 'Accueil.md', tags: ['index'], text: 'La porte d’entrée : mes réflexions du moment, les projets en cours, mes modèles favoris.' },
    { title: '2026-11-29', path: 'Journal/2026-11-29.md', tags: ['journal'], text: 'Organisé la sortie astro et relié trois vieilles notes au passage.' },
    { title: 'Sortie astro', path: 'Voyages/Sortie astro.md', tags: ['voyage', 'étoiles'], text: 'Finir le chapitre sur les lentilles gravitationnelles avant de partir, puis caler l’itinéraire avec Mei.' },
    { title: 'Journal de lecture', path: 'Lecture/Journal de lecture.md', tags: ['lecture'], text: 'Trois livres finis ce mois-ci, et la phrase à garder de chacun.' },
    { title: 'Lentille gravitationnelle', path: 'Lecture/Lentille gravitationnelle.md', tags: ['astronomie', 'lecture'], text: 'Les corps massifs courbent la lumière qui passe : les galaxies lointaines sont grossies et étirées en arcs.' },
    { title: 'Client A', path: 'Projets/Client A.md', tags: ['projets/client-a'], text: 'Phase deux : export PDF, étiquettes en lot, hors ligne d’abord.' },
    { title: 'Bilan de la semaine', path: 'Bilans/Bilan de la semaine.md', tags: ['bilan'], text: 'Neuf notes écrites cette semaine, quatorze nouveaux liens, deux étiquettes obsolètes supprimées.' },
    { title: 'Boîte à idées', path: 'Boîte à idées.md', tags: ['idées'], text: 'La recherche comme un puits gravitationnel : plus on tape, plus les résultats tombent près.' },
    { title: 'Réunion 27-11', path: 'Projets/Réunion 27-11.md', tags: ['projets/client-a', 'réunions'], text: 'Livraison confirmée pour le 18 décembre ; revue de design la semaine prochaine.' },
    { title: 'Feuille de route', path: 'Projets/Feuille de route.md', tags: ['plans'], text: 'T1 : d’abord la nouvelle vue du graphe local, le mobile ensuite.' },
    { title: 'Extraits', path: 'Lecture/Extraits.md', tags: ['lecture'], text: 'Les belles phrases arrivent d’abord ici, je les relie à leurs notes ensuite.' },
    { title: 'Plan d’écriture', path: 'Plan d’écriture.md', tags: ['écriture'], text: 'Au moins un texte long par semaine, sujets puisés dans les extraits.' },
    { title: 'Apprendre Rust', path: 'Apprentissage/Apprendre Rust.md', tags: ['apprentissage'], text: 'Possession, emprunt et durées de vie : une semaine avec le livre officiel.' },
    { title: 'Itinéraire Kyoto', path: 'Voyages/Itinéraire Kyoto.md', tags: ['voyage'], text: 'Jour trois : le chemin de la Philosophie, puis un coin bien noir pour les étoiles.' },
    { title: 'Matériel photo', path: 'Photo/Matériel photo.md', tags: ['photo'], text: '14 mm f/1.8, un suiveur d’étoiles, deux batteries de rechange et une frontale rouge.' },
    { title: 'Modèle de journal', path: 'Modèles/Journal.md', tags: ['modèles'], text: '{{date}} {{weekday}} : les trois choses importantes du jour.' },
    { title: 'Objectifs de l’année', path: 'Objectifs de l’année.md', tags: ['plans', 'photo'], text: 'Lire 24 livres et photographier une arche complète de la Voie lactée.' },
    { title: 'Sites à ciel noir', path: 'Voyages/Sites à ciel noir.md', tags: ['voyage', 'étoiles'], text: 'Réserves Bortle 1 et 2, idéales pour photographier la Voie lactée.' },
  ],

  // La bibliothèque d’exemple dans la fenêtre Nolora de la page.
  notebook: {
    ui: {
      library: 'Bibliothèque d’exemple', words: n => `${n} mot${n > 1 ? 's' : ''}`, source: 'Source', preview: 'Aperçu',
      readOnly: 'Exemple en lecture seule', closeTab: name => `Fermer « ${name} »`, close: 'Fermer l’onglet actif', minimize: 'Réduire',
      zoom: 'Agrandir la fenêtre', unzoom: 'Restaurer la fenêtre', sidebar: 'Afficher ou masquer la barre latérale', empty: 'Aucune note ouverte',
      emptyHint: 'Choisissez-en une dans la barre latérale.', clearFilter: 'Effacer le filtre d’étiquette', hint: 'Choisissez une note à gauche pour voir son rendu',
      hintNarrow: 'Touchez le bouton de la barre latérale pour voir toutes les notes', restore: 'Cliquez pour restaurer la fenêtre', root: 'Bibliothèque',
      kinds: { text: 'Texte', math: 'Formules', board: 'Canevas', mind: 'Carte mentale', flow: 'Organigramme', data: 'Vue de données', code: 'Code', daily: 'Journal' },
    },
    folders: { writing: 'Écriture', math: 'Formules', board: 'Canevas', mind: 'Cartes mentales', flow: 'Organigrammes', data: 'Vues de données', code: 'Code', daily: 'Journal' },
    names: {
      welcome: 'Bienvenue', trip: 'Sortie astro', quotes: 'Notes de lecture', lensing: 'Lentille gravitationnelle', orbits: 'Aide-mémoire des orbites',
      route: 'Nuit d’observation', method: 'Ma prise de notes', review: 'Bilan de la semaine', books: 'Liste de lecture', release: 'Suivi des versions',
      snippets: 'Extraits de code', today: '2026-11-29',
    },
    tags: {
      index: 'index', travel: 'voyage', stars: 'étoiles', reading: 'lecture', astronomy: 'astronomie',
      method: 'méthode', review: 'bilan', project: 'projet', dev: 'dev', daily: 'journal',
    },
    board: {
      window: 'Créneau idéal 21:30 – 22:40', camp: 'Camping 19:00', drive: 'En voiture, 40 min', sky: 'Nuages < 30 % ?',
      peak: 'Sommet 21:30 · Voie lactée', kit: 'Frontale rouge\nBatteries ×2\nThermos', moon: 'Lever de lune à 22:40,\nun créneau d’une heure',
      yes: 'oui', no: 'non, un autre soir',
    },
    mind: {
      root: 'Second cerveau',
      collect: 'Capturer', collectItems: ['Notes rapides', 'Captures web', 'Modèle de journal'],
      organize: 'Organiser', organizeItems: ['Dossiers', 'Étiquettes imbriquées', 'Favoris'],
      link: 'Relier', linkItems: ['Liens wiki [[ ]]', 'Rétroliens', 'Carte du ciel'],
      review: 'Revoir', reviewItems: ['Bilan de la semaine', 'Historique des versions'],
    },
    flow: {
      start: 'Dimanche soir', open: 'Ouvrir le journal de la semaine', check: 'Mentions non liées ?', link: 'Les lier via les rétroliens',
      write: 'Écrire trois lignes', end: 'Terminé', yes: 'oui', no: 'non',
    },
    books: {
      fields: { title: 'Titre', author: 'Auteur', status: 'Statut', rating: 'Note', finished: 'Fini le' },
      status: { want: 'À lire', reading: 'En cours', done: 'Lu' },
      views: { grid: 'Tableau', kanban: 'Kanban', gallery: 'Galerie', calendar: 'Calendrier' },
      items: [
        ['Un point bleu pâle', 'Carl Sagan'],
        ['Une brève histoire du temps', 'Stephen Hawking'],
        ['L’astrophysique pour les gens pressés', 'Neil deGrasse Tyson'],
        ['Une histoire de tout, ou presque', 'Bill Bryson'],
        ['Cosmos', 'Carl Sagan'],
        ['Le Problème à trois corps', 'Liu Cixin'],
      ],
    },
    release: {
      fields: { title: 'Tâche', stage: 'Étape', area: 'Domaine' },
      stages: { todo: 'À faire', doing: 'En cours', shipped: 'Livré' },
      views: { kanban: 'Kanban', grid: 'Tableau' },
      items: [
        ['Vue locale de la carte du ciel', 'Graphe'],
        ['En-têtes de l’export PDF', 'Export'],
        ['Guides d’alignement du canevas', 'Canevas'],
        ['Interface en sept langues', 'i18n'],
        ['Sauvegardes programmées', 'Stockage'],
        ['Lecture sur mobile', 'Plateforme'],
      ],
    },
    // Corps des notes en Markdown. `blk` est le bloc sérialisé des notes qui en contiennent un.
    bodies: {
      welcome: N => `# Bienvenue dans la bibliothèque d’exemple

Chaque dossier à gauche contient un type de note. Ouvrez-en une pour voir le rendu de Nolora. **Source**, en bas à droite, montre ce qu’il y a sur le disque : un simple fichier \`.md\`.

- [[${N.route}]] Canevas : pense-bêtes, formes, connecteurs et dessin libre
- [[${N.method}]] Carte mentale déployée des deux côtés
- [[${N.lensing}]] LaTeX en ligne et en bloc
- [[${N.review}]] Organigramme
- [[${N.books}]] Un tableau, quatre vues
- [[${N.snippets}]] Coloration syntaxique
`,
      trip: N => `# Sortie astro

Lire d’abord [[${N.lensing}]], puis revoir l’[[${N.route}|itinéraire]] avec **Mei**.

- [x] Réserver le camping loin des lumières
- [ ] Emporter le trépied et les batteries de rechange
- [ ] Télécharger une carte du ciel hors ligne

> La Voie lactée culmine après 22 heures, et la lune ne se lève qu’à 22:40.

| Heure | Programme |
| --- | --- |
| 19:00 | Arrivée au camping, montage de la tente |
| 21:30 | Au sommet, début des photos |
| 23:30 | Redescente |
`,
      quotes: N => `# Notes de lecture

> De ce point de vue lointain, la Terre peut sembler sans intérêt particulier.
>
> C’est ici. C’est notre foyer. C’est nous.

Recopié en lisant *Un point bleu pâle*. L’idée va sur la branche « Revoir » de [[${N.method}]].

---

1. Écrire, c’est achever sa pensée
2. Les liens ressemblent plus à la mémoire que les dossiers
3. Chaque relecture est un autre livre
`,
      lensing: () => `# Lentille gravitationnelle

Les corps massifs courbent la lumière qui passe près d’eux. Quand la source, la lentille et l’observateur sont alignés, l’image s’étire en un anneau dont le rayon angulaire est l’angle d’Einstein :

$$
\\theta_E = \\sqrt{\\frac{4GM}{c^2}\\,\\frac{D_{LS}}{D_L\\,D_S}}
$$

Hors alignement, l’équation de la lentille donne la position des images :

$$
\\beta = \\theta - \\frac{\\theta_E^{2}}{\\theta}
$$

Les formules marchent aussi en ligne : la lumière qui frôle le Soleil est déviée d’environ $\\alpha \\approx 1.75''$, et $E = mc^2$.
`,
      orbits: () => `# Aide-mémoire des orbites

| Grandeur | Formule |
| --- | --- |
| Rayon de Schwarzschild | $r_s = \\dfrac{2GM}{c^2}$ |
| Vitesse de libération | $v_e = \\sqrt{\\dfrac{2GM}{r}}$ |
| Troisième loi de Kepler | $T^2 \\propto a^3$ |

Période d’une orbite de demi-grand axe $a$ autour d’une masse $M$ :

$$
T = 2\\pi\\sqrt{\\frac{a^{3}}{GM}}
$$
`,
      route: (N, blk) => `# Nuit d’observation

Toute la soirée sur un canevas : pense-bêtes, formes, connecteurs et dessin libre, le tout dans une seule note.

${blk}
`,
      method: (N, blk) => `# Ma prise de notes

${blk}

Chaque branche se replie, change de couleur, ou passe en disposition d’un seul côté, verticale ou en arête de poisson.
`,
      review: (N, blk) => `# Bilan de la semaine

Dix minutes chaque dimanche soir pour relier les notes de la semaine.

${blk}
`,
      books: (N, blk) => `# Liste de lecture

Les mêmes fiches, affichées en tableau, kanban, galerie et calendrier.

${blk}
`,
      release: (N, blk) => `# Suivi des versions

${blk}
`,
      snippets: () => `# Extraits de code

Compter les liens wiki d’une note :

${fence}rust
/// Compte les [[liens wiki]] d'une note
fn count_links(note: &str) -> usize {
    note.match_indices("[[").count()
}
${fence}

Trouver tous les rétroliens d’une note :

${fence}typescript
export function backlinks(notes: Note[], title: string) {
  const mark = \`[[\${title}]]\`;
  return notes.filter(note => note.body.includes(mark));
}
${fence}
`,
      today: N => `# Samedi 29 novembre

## Les trois choses importantes du jour

- [x] Mettre au propre la [[${N.trip}]]
- [x] Ajouter les formules dans [[${N.lensing}]]
- [ ] Faire le [[${N.review}]]

## Brouillon

Les nuages se sont dissipés plus tôt que prévu. Demain soir, la Voie lactée devrait se montrer.
`,
    },
  },
};
