/*
 * Deutsch. Same keys, shapes and HTML as the English template (en.js). Notes reference each
 * other by title, so [[links]] in `bodies` use the names from `notebook.names`.
 */
const fence = '```';

export default {
  // Page copy, keyed by the data-i18n attributes in index.html.
  page: {
    'meta.title': 'Nolora · Jede Notiz ist ein Stern',
    'meta.description': 'Nolora ist eine Offline-App für Markdown-Notizen auf dem Desktop. Verknüpfe Ideen zu Sternbildern und behalte jede Notiz als einfache .md-Datei auf deiner eigenen Festplatte.',
    'a11y.skip': 'Zum Inhalt springen',
    'nav.stars': 'Sternkarte',
    'nav.write': 'Schreiben',
    'nav.search': 'Suche',
    'nav.local': 'Lokal',
    'nav.download': 'Herunterladen',

    'hero.kicker': 'Markdown-Notizen, offline · macOS · Windows · Linux',
    'hero.title': 'Jede Notiz<br>ist ein <em>Stern</em>.',
    'hero.lede': 'Verknüpfe Ideen zu Sternbildern. Jede Notiz ist eine einfache <code>.md</code>-Datei auf deiner Festplatte. Läuft offline, ganz ohne Konto.',
    'hero.cta': 'Kostenlos herunterladen',
    'hero.try': 'Beispielbibliothek ansehen ↓',
    'hero.scroll': 'Nach unten scrollen',

    'stars.kicker': 'Sternkarte',
    'stars.title': 'Ein Link, und ein Sternbild leuchtet auf.',
    'stars.body': 'Tippe <kbd>[[</kbd>, um eine Notiz zu verlinken. Rückverweise entstehen von selbst. Die Notiz mit den meisten Links leuchtet golden.',

    'write.kicker': 'Schreiben',
    'write.title': 'In Markdown schreiben, schön gesetzt lesen.',
    'write.body': 'Öffne links eine Notiz und sieh, wie Canvas, Mindmaps und Formeln gesetzt werden. <kbd>⌘E</kbd> zeigt den Quelltext.',
    'write.window': 'Nolora-Beispielbibliothek',

    'search.kicker': 'Suche',
    'search.title': '<span class="line">Drück <kbd class="kbd-display">⌘K</kbd>.</span><span class="line">Alles fällt dir zu.</span>',
    'search.body': 'Titel, Tags und Text zugleich, komplett auf deinem Rechner.',
    'search.label': 'Suchdemo',
    'search.placeholder': 'Notizen durchsuchen…',
    'search.scope': 'Suchbereich',
    'search.all': 'Alle',
    'search.titleScope': 'Titel',
    'search.tagScope': 'Tags',
    'search.bodyScope': 'Text',

    'local.kicker': 'Lokal',
    'local.title': 'Deine Notizen bleiben auf deiner Festplatte.',
    'local.body': 'Einfache <code>.md</code>-Dateien, die jeder Editor öffnet. Kein Konto, kein Tracking.',
    'local.finderLabel': 'Die Bibliothek auf der Festplatte',
    'local.vault': 'Notizen',
    'local.colName': 'Name',
    'local.colDate': 'Änderungsdatum',
    'local.colSize': 'Größe',
    'local.files': '<li class="fi-row is-folder" style="--depth:0"><span class="fi-name">Tagebuch</span><span class="fi-date">Heute 21:40</span><span class="fi-size">—</span></li><li class="fi-row is-md" style="--depth:1"><span class="fi-name">2026-11-29.md</span><span class="fi-date">Heute 21:40</span><span class="fi-size">1,2 KB</span></li><li class="fi-row is-folder" style="--depth:0"><span class="fi-name">Reisen</span><span class="fi-date">Gestern 18:12</span><span class="fi-size">—</span></li><li class="fi-row is-md is-selected" style="--depth:1"><span class="fi-name">Sternenausflug.md</span><span class="fi-date">Gestern 18:12</span><span class="fi-size">2,4 KB</span></li><li class="fi-row is-md" style="--depth:1"><span class="fi-name">Sternenparks.md</span><span class="fi-date">27.11.2026</span><span class="fi-size">0,9 KB</span></li><li class="fi-row is-folder" style="--depth:0"><span class="fi-name">Lesen</span><span class="fi-date">25.11.2026</span><span class="fi-size">—</span></li><li class="fi-row is-md" style="--depth:1"><span class="fi-name">Gravitationslinsen.md</span><span class="fi-date">25.11.2026</span><span class="fi-size">3,1 KB</span></li>',
    'local.summary': '4 Notizen, insgesamt 7,6 KB · alles reiner Text',
    'local.l1t': 'Versionsverlauf',
    'local.l1': 'Zeile für Zeile vergleichen, mit einem Klick wiederherstellen.',
    'local.l2t': 'Automatische Backups',
    'local.l2': 'Täglich oder wöchentlich als ZIP.',
    'local.l3t': 'Konfliktschutz',
    'local.l3': 'Ändert sich eine Datei woanders, entscheidest du, welche bleibt.',

    'catalog.kicker': 'Katalog',
    'catalog.title': 'Und alles andere.',
    'cat.1t': 'Tabs',
    'cat.1': 'Anheften, sortieren, wieder öffnen',
    'cat.2t': 'Tagesnotizen',
    'cat.2': 'Heute, mit einem Tastendruck',
    'cat.3t': 'Datenansichten',
    'cat.3': 'Tabelle, Kanban, Kalender, Galerie',
    'cat.4t': 'Canvas und Mindmaps',
    'cat.4': 'Stift, Formen, Verbinder',
    'cat.5t': 'Einfügen und umwandeln',
    'cat.5': 'Web und Word zu Markdown',
    'cat.6t': 'Anhänge',
    'cat.6': 'Reinziehen oder zum Bildhosting hochladen',
    'cat.7t': 'Gliederung und Rückverweise',
    'cat.7': 'Alles in der Seitenleiste',
    'cat.8t': 'Sieben Sprachen',
    'cat.8': '中&nbsp;· 繁&nbsp;· EN&nbsp;· 日&nbsp;· FR&nbsp;· ES&nbsp;· DE',

    'dl.title': 'Beginne mit deinem <em>ersten Stern</em>.',
    'dl.body': 'Kostenlos herunterladen, Ordner öffnen, erste Notiz schreiben.',
    'dl.fine': 'v0.1.2 · <a href="https://github.com/peng2132/Nolora/releases" target="_blank" rel="noopener">GitHub Releases</a>',
    'foot.privacy': 'Wir sammeln keine persönlichen Daten. Deine Notizen bleiben in dem Ordner, den du wählst.',
  },

  // Strings the page scripts build at runtime.
  ui: {
    languageMenu: 'Sprache',
    cardLinked: n => `Verknüpft mit <b>${n}</b> ${n === 1 ? 'Notiz' : 'Notizen'}`,
    searchEmpty: 'Keine Treffer. Versuch ein anderes Wort oder einen anderen Bereich.',
    searchDemo: 'Stern',
  },

  // The constellation and the ⌘K demo. Same order in every locale; index 0 is the golden hub.
  notes: [
    { title: 'Start', path: 'Start.md', tags: ['index'], text: 'Der Einstieg: was mich gerade beschäftigt, laufende Projekte, Vorlagen, die ich oft brauche.' },
    { title: '2026-11-29', path: 'Tagebuch/2026-11-29.md', tags: ['tagebuch'], text: 'Den Sternenausflug geplant und nebenbei drei alte Notizen verknüpft.' },
    { title: 'Sternenausflug', path: 'Reisen/Sternenausflug.md', tags: ['reisen', 'sterne'], text: 'Vor der Abfahrt das Kapitel über Gravitationslinsen fertig lesen, dann mit Mei die Route abstimmen.' },
    { title: 'Lesetagebuch', path: 'Lesen/Lesetagebuch.md', tags: ['lesen'], text: 'Drei Bücher diesen Monat beendet und aus jedem der eine Satz, der bleiben soll.' },
    { title: 'Gravitationslinsen', path: 'Lesen/Gravitationslinsen.md', tags: ['astronomie', 'lesen'], text: 'Massereiche Körper lenken vorbeiziehendes Licht ab, so werden ferne Galaxien vergrößert und zu Bögen gedehnt.' },
    { title: 'Kunde A', path: 'Projekte/Kunde A.md', tags: ['projekte/kunde-a'], text: 'Phase zwei: PDF-Export, Tags für viele Notizen auf einmal, offline zuerst.' },
    { title: 'Wochenrückblick', path: 'Rückblicke/Wochenrückblick.md', tags: ['rückblick'], text: 'Diese Woche neun Notizen geschrieben, vierzehn neue Links, zwei veraltete Tags entfernt.' },
    { title: 'Ideensammlung', path: 'Ideensammlung.md', tags: ['ideen'], text: 'Suche als Gravitationstrichter: Je mehr du tippst, desto näher fallen die Ergebnisse.' },
    { title: 'Besprechung 27.11', path: 'Projekte/Besprechung 27.11.md', tags: ['projekte/kunde-a', 'besprechungen'], text: 'Lieferung zum 18. Dezember bestätigt, Design-Review nächste Woche.' },
    { title: 'Roadmap', path: 'Projekte/Roadmap.md', tags: ['pläne'], text: 'Q1: zuerst die neue lokale Graphansicht, danach Mobile.' },
    { title: 'Lieblingsstellen', path: 'Lesen/Lieblingsstellen.md', tags: ['lesen'], text: 'Gute Sätze landen zuerst hier und werden später mit ihren Notizen verknüpft.' },
    { title: 'Schreibplan', path: 'Schreibplan.md', tags: ['schreiben'], text: 'Mindestens ein langer Text pro Woche, die Themen aus den Lieblingsstellen.' },
    { title: 'Rust lernen', path: 'Lernen/Rust lernen.md', tags: ['lernen'], text: 'Ownership, Borrowing und Lifetimes: eine Woche mit dem offiziellen Buch.' },
    { title: 'Kyoto-Reiseplan', path: 'Reisen/Kyoto-Reiseplan.md', tags: ['reisen'], text: 'Tag drei: der Philosophenweg, abends dann irgendwohin, wo es dunkel genug für die Sterne ist.' },
    { title: 'Fotoausrüstung', path: 'Foto/Fotoausrüstung.md', tags: ['foto'], text: '14 mm f/1,8, eine Sternnachführung, zwei Ersatzakkus und eine rote Stirnlampe.' },
    { title: 'Tagesvorlage', path: 'Vorlagen/Tagesnotiz.md', tags: ['vorlagen'], text: '{{date}} {{weekday}}: die drei Dinge, die heute zählen.' },
    { title: 'Jahresziele', path: 'Jahresziele.md', tags: ['pläne', 'foto'], text: '24 Bücher lesen und einmal den ganzen Bogen der Milchstraße fotografieren.' },
    { title: 'Sternenparks', path: 'Reisen/Sternenparks.md', tags: ['reisen', 'sterne'], text: 'Schutzgebiete der Bortle-Klassen eins und zwei, ideal für Fotos der Milchstraße.' },
  ],

  // The sample vault in the page's Nolora window.
  notebook: {
    ui: {
      library: 'Beispielbibliothek', words: n => `${n} Wörter`, source: 'Quelltext', preview: 'Vorschau',
      readOnly: 'Schreibgeschützt', closeTab: name => `„${name}“ schließen`, close: 'Aktuellen Tab schließen', minimize: 'Minimieren',
      zoom: 'Fenster vergrößern', unzoom: 'Fenster wiederherstellen', sidebar: 'Seitenleiste ein- oder ausblenden', empty: 'Keine Notiz geöffnet',
      emptyHint: 'Wähle eine in der Seitenleiste.', clearFilter: 'Tag-Filter entfernen', hint: 'Wähle links eine Notiz und sieh, wie sie dargestellt wird',
      hintNarrow: 'Tippe auf das Seitenleisten-Symbol, um alle Notizen zu sehen', restore: 'Klicken, um das Fenster wiederherzustellen', root: 'Bibliothek',
      kinds: { text: 'Text', math: 'Formeln', board: 'Canvas', mind: 'Mindmap', flow: 'Flussdiagramm', data: 'Datenansicht', code: 'Code', daily: 'Tagesnotiz' },
    },
    folders: { writing: 'Schreiben', math: 'Formeln', board: 'Canvas', mind: 'Mindmaps', flow: 'Flussdiagramme', data: 'Datenansichten', code: 'Code', daily: 'Tagebuch' },
    names: {
      welcome: 'Willkommen', trip: 'Sternenausflug', quotes: 'Lesenotizen', lensing: 'Gravitationslinsen', orbits: 'Spickzettel Umlaufbahnen',
      route: 'Sternennacht', method: 'Wie ich Notizen mache', review: 'Wochenrückblick', books: 'Leseliste', release: 'Release-Board',
      snippets: 'Code-Schnipsel', today: '2026-11-29',
    },
    tags: {
      index: 'index', travel: 'reisen', stars: 'sterne', reading: 'lesen', astronomy: 'astronomie',
      method: 'methode', review: 'rückblick', project: 'projekt', dev: 'entwicklung', daily: 'tagebuch',
    },
    board: {
      window: 'Beste Zeit 21:30 – 22:40', camp: 'Camp 19:00', drive: 'Auffahrt, 40 Min.', sky: 'Wolken < 30 %?',
      peak: 'Gipfel 21:30 · Milchstraße', kit: 'Rote Stirnlampe\nErsatzakkus ×2\nThermoskanne', moon: 'Mond erst um 22:40,\neine Stunde Zeit',
      yes: 'ja', no: 'nein, ein andermal',
    },
    mind: {
      root: 'Zweites Gehirn',
      collect: 'Sammeln', collectItems: ['Schnelle Notizen', 'Web-Clips', 'Tagesvorlage'],
      organize: 'Ordnen', organizeItems: ['Ordner', 'Verschachtelte Tags', 'Favoriten'],
      link: 'Verknüpfen', linkItems: ['Wikilinks [[ ]]', 'Rückverweise', 'Sternkarte'],
      review: 'Reflektieren', reviewItems: ['Wochenrückblick', 'Versionsverlauf'],
    },
    flow: {
      start: 'Sonntagabend', open: 'Tagesnotizen der Woche öffnen', check: 'Erwähnungen ohne Link?', link: 'In den Rückverweisen verlinken',
      write: 'Drei Zeilen schreiben', end: 'Fertig', yes: 'ja', no: 'nein',
    },
    books: {
      fields: { title: 'Titel', author: 'Autor', status: 'Status', rating: 'Bewertung', finished: 'Ausgelesen' },
      status: { want: 'Will ich lesen', reading: 'Lese ich', done: 'Gelesen' },
      views: { grid: 'Tabelle', kanban: 'Kanban', gallery: 'Galerie', calendar: 'Kalender' },
      items: [
        ['Blauer Punkt im All', 'Carl Sagan'],
        ['Eine kurze Geschichte der Zeit', 'Stephen Hawking'],
        ['Astrophysik für Eilige', 'Neil deGrasse Tyson'],
        ['Eine kurze Geschichte von fast allem', 'Bill Bryson'],
        ['Unser Kosmos', 'Carl Sagan'],
        ['Die drei Sonnen', 'Liu Cixin'],
      ],
    },
    release: {
      fields: { title: 'Aufgabe', stage: 'Phase', area: 'Bereich' },
      stages: { todo: 'Offen', doing: 'In Arbeit', shipped: 'Ausgeliefert' },
      views: { kanban: 'Kanban', grid: 'Tabelle' },
      items: [
        ['Lokale Ansicht für die Sternkarte', 'Graph'],
        ['Kopfzeilen im PDF-Export', 'Export'],
        ['Hilfslinien im Canvas', 'Canvas'],
        ['Oberfläche in sieben Sprachen', 'i18n'],
        ['Automatische Backups', 'Speicher'],
        ['Lesen auf Mobilgeräten', 'Plattform'],
      ],
    },
    // Note bodies in Markdown. `blk` is the serialised block for notes that hold one.
    bodies: {
      welcome: N => `# Willkommen in der Beispielbibliothek

Jeder Ordner links enthält eine Art von Notiz. Öffne eine und sieh, wie Nolora sie darstellt. **Quelltext** unten rechts zeigt, wie sie auf der Festplatte aussieht: eine einfache \`.md\`-Datei.

- [[${N.route}]] Canvas: Haftnotizen, Formen, Verbinder und Freihand
- [[${N.method}]] Mindmap, nach beiden Seiten aufgefächert
- [[${N.lensing}]] LaTeX im Text und als Block
- [[${N.review}]] Flussdiagramm
- [[${N.books}]] Eine Tabelle, vier Ansichten
- [[${N.snippets}]] Syntaxhervorhebung
`,
      trip: N => `# Sternenausflug

Erst [[${N.lensing}]] lesen, dann mit **Mei** die [[${N.route}|Route]] durchgehen.

- [x] Zeltplatz im Sternenpark buchen
- [ ] Stativ und Ersatzakkus einpacken
- [ ] Offline-Sternkarte herunterladen

> Die Milchstraße steht nach zehn am höchsten, und der Mond geht erst um 22:40 auf.

| Zeit | Plan |
| --- | --- |
| 19:00 | Ankunft im Camp, Zelt aufbauen |
| 21:30 | Gipfel, Fotos machen |
| 23:30 | Abstieg |
`,
      quotes: N => `# Lesenotizen

> Von diesem fernen Aussichtspunkt aus mag die Erde nicht besonders interessant erscheinen.
>
> Das ist hier. Das ist unser Zuhause. Das sind wir.

Notiert beim Lesen von *Blauer Punkt im All*. Der Gedanke kommt an den Ast „Reflektieren“ in [[${N.method}]].

---

1. Erst beim Aufschreiben wird ein Gedanke fertig
2. Links sind dem Gedächtnis näher als Ordner
3. Jedes Wiederlesen ist ein anderes Buch
`,
      lensing: () => `# Gravitationslinsen

Massereiche Körper lenken vorbeiziehendes Licht ab. Stehen Quelle, Linse und Beobachter auf einer Linie, wird das Bild zu einem Ring gedehnt, dessen Winkelradius der Einstein-Winkel ist:

$$
\\theta_E = \\sqrt{\\frac{4GM}{c^2}\\,\\frac{D_{LS}}{D_L\\,D_S}}
$$

Abseits dieser Linie sagt die Linsengleichung, wo die Bilder erscheinen:

$$
\\beta = \\theta - \\frac{\\theta_E^{2}}{\\theta}
$$

Formeln gehen auch im Text: Licht, das die Sonne streift, wird um etwa $\\alpha \\approx 1.75''$ abgelenkt, und $E = mc^2$.
`,
      orbits: () => `# Spickzettel Umlaufbahnen

| Größe | Formel |
| --- | --- |
| Schwarzschild-Radius | $r_s = \\dfrac{2GM}{c^2}$ |
| Fluchtgeschwindigkeit | $v_e = \\sqrt{\\dfrac{2GM}{r}}$ |
| Drittes Keplersches Gesetz | $T^2 \\propto a^3$ |

Die Umlaufzeit einer Bahn mit großer Halbachse $a$ um eine Masse $M$:

$$
T = 2\\pi\\sqrt{\\frac{a^{3}}{GM}}
$$
`,
      route: (N, blk) => `# Sternennacht

Der ganze Abend auf einem Canvas: Haftnotizen, Formen, Verbinder und Freihand, alles in einer einzigen Notiz.

${blk}
`,
      method: (N, blk) => `# Wie ich Notizen mache

${blk}

Jeder Ast lässt sich einklappen, umfärben oder auf einseitiges, vertikales oder Fischgräten-Layout umstellen.
`,
      review: (N, blk) => `# Wochenrückblick

Jeden Sonntagabend zehn Minuten, um die Notizen der Woche miteinander zu verknüpfen.

${blk}
`,
      books: (N, blk) => `# Leseliste

Dieselben Einträge als Tabelle, Kanban, Galerie und Kalender.

${blk}
`,
      release: (N, blk) => `# Release-Board

${blk}
`,
      snippets: () => `# Code-Schnipsel

Die Wikilinks in einer Notiz zählen:

${fence}rust
/// Zählt die [[Wikilinks]] in einer Notiz
fn count_links(note: &str) -> usize {
    note.match_indices("[[").count()
}
${fence}

Alle Rückverweise auf eine Notiz finden:

${fence}typescript
export function backlinks(notes: Note[], title: string) {
  const mark = \`[[\${title}]]\`;
  return notes.filter(note => note.body.includes(mark));
}
${fence}
`,
      today: N => `# Samstag, 29. November

## Drei Dinge, die heute zählen

- [x] [[${N.trip}]] aufräumen
- [x] Formeln in [[${N.lensing}]] ergänzen
- [ ] [[${N.review}]] machen

## Schmierzettel

Die Wolken sind früher aufgerissen als vorhergesagt. Morgen Nacht sollte die Milchstraße zu sehen sein.
`,
    },
  },
};
