/*
 * Español (internacional neutro). Misma estructura que en.js: mismas claves, mismas formas,
 * el mismo HTML dentro de las cadenas. Los [[enlaces]] de `bodies` usan los nombres de
 * `notebook.names`.
 */
const fence = '```';

export default {
  // Page copy, keyed by the data-i18n attributes in index.html.
  page: {
    'meta.title': 'Nolora · Cada nota es una estrella',
    'meta.description': 'Nolora es una app de notas Markdown sin conexión para escritorio. Enlaza ideas en constelaciones y guarda cada nota como un simple archivo .md en tu propio disco.',
    'a11y.skip': 'Saltar al contenido',
    'nav.stars': 'Mapa estelar',
    'nav.write': 'Escritura',
    'nav.search': 'Búsqueda',
    'nav.local': 'Local',
    'nav.download': 'Descargar',

    'hero.kicker': 'Notas Markdown sin conexión · macOS · Windows · Linux',
    'hero.title': 'Cada nota<br>es una <em>estrella</em>.',
    'hero.lede': 'Enlaza ideas en constelaciones. Cada nota es un simple archivo <code>.md</code> en tu disco. Sin conexión y sin cuenta.',
    'hero.cta': 'Descargar gratis',
    'hero.try': 'Ver una biblioteca de ejemplo ↓',
    'hero.scroll': 'Desplázate hacia abajo',

    'stars.kicker': 'Mapa estelar',
    'stars.title': 'Escribe un enlace, enciende una constelación.',
    'stars.body': 'Escribe <kbd>[[</kbd> para enlazar una nota; los retroenlaces aparecen solos. La nota con más enlaces brilla en dorado.',

    'write.kicker': 'Escritura',
    'write.title': 'Escribe en Markdown, lee texto bien maquetado.',
    'write.body': 'Abre una nota a la izquierda y mira cómo quedan los lienzos, los mapas mentales y las fórmulas. <kbd>⌘E</kbd> muestra el código fuente.',
    'write.window': 'Biblioteca de ejemplo de Nolora',

    'search.kicker': 'Búsqueda',
    'search.title': '<span class="line">Pulsa <kbd class="kbd-display">⌘K</kbd>.</span><span class="line">Todo cae hacia ti.</span>',
    'search.body': 'Títulos, etiquetas y texto a la vez, todo en tu propio equipo.',
    'search.label': 'Demo de búsqueda',
    'search.placeholder': 'Buscar notas…',
    'search.scope': 'Ámbito de búsqueda',
    'search.all': 'Todo',
    'search.titleScope': 'Títulos',
    'search.tagScope': 'Etiquetas',
    'search.bodyScope': 'Texto',

    'local.kicker': 'Local',
    'local.title': 'Tus notas viven en tu propio disco.',
    'local.body': 'Simples archivos <code>.md</code> que abre cualquier editor. Sin cuenta ni analíticas.',
    'local.finderLabel': 'La biblioteca en el disco',
    'local.vault': 'Notas',
    'local.colName': 'Nombre',
    'local.colDate': 'Modificado',
    'local.colSize': 'Tamaño',
    'local.files': '<li class="fi-row is-folder" style="--depth:0"><span class="fi-name">Diario</span><span class="fi-date">Hoy 21:40</span><span class="fi-size">—</span></li><li class="fi-row is-md" style="--depth:1"><span class="fi-name">2026-11-29.md</span><span class="fi-date">Hoy 21:40</span><span class="fi-size">1,2 KB</span></li><li class="fi-row is-folder" style="--depth:0"><span class="fi-name">Viajes</span><span class="fi-date">Ayer 18:12</span><span class="fi-size">—</span></li><li class="fi-row is-md is-selected" style="--depth:1"><span class="fi-name">Viaje a ver estrellas.md</span><span class="fi-date">Ayer 18:12</span><span class="fi-size">2,4 KB</span></li><li class="fi-row is-md" style="--depth:1"><span class="fi-name">Cielos oscuros.md</span><span class="fi-date">27 nov 2026</span><span class="fi-size">0,9 KB</span></li><li class="fi-row is-folder" style="--depth:0"><span class="fi-name">Lectura</span><span class="fi-date">25 nov 2026</span><span class="fi-size">—</span></li><li class="fi-row is-md" style="--depth:1"><span class="fi-name">Lentes gravitacionales.md</span><span class="fi-date">25 nov 2026</span><span class="fi-size">3,1 KB</span></li>',
    'local.summary': '4 notas, 7,6 KB en total · todo en texto plano',
    'local.l1t': 'Historial de versiones',
    'local.l1': 'Compara línea a línea y restaura con un clic.',
    'local.l2t': 'Copias de seguridad programadas',
    'local.l2': 'Un ZIP cada día o cada semana.',
    'local.l3t': 'Protección ante conflictos',
    'local.l3': 'Si un archivo cambia en otro lugar, tú eliges cuál conservar.',

    'catalog.kicker': 'Catálogo',
    'catalog.title': 'Y todo lo demás.',
    'cat.1t': 'Pestañas',
    'cat.1': 'Fijar, reordenar, reabrir',
    'cat.2t': 'Notas diarias',
    'cat.2': 'Hoy, con una sola tecla',
    'cat.3t': 'Vistas de datos',
    'cat.3': 'Tabla, kanban, calendario, galería',
    'cat.4t': 'Lienzo y mapas mentales',
    'cat.4': 'Lápiz, formas, conectores',
    'cat.5t': 'Pegar y convertir',
    'cat.5': 'De la web y Word a Markdown',
    'cat.6t': 'Adjuntos',
    'cat.6': 'Arrástralos o súbelos a un servicio de imágenes',
    'cat.7t': 'Esquema y retroenlaces',
    'cat.7': 'Todo en el panel lateral',
    'cat.8t': 'Siete idiomas',
    'cat.8': '中&nbsp;· 繁&nbsp;· EN&nbsp;· 日&nbsp;· FR&nbsp;· ES&nbsp;· DE',

    'dl.title': 'Empieza por tu <em>primera estrella</em>.',
    'dl.body': 'Descarga gratis, abre una carpeta y escribe tu primera nota.',
    'dl.fine': 'v0.1.6 · <a href="https://github.com/peng2132/Nolora/releases" target="_blank" rel="noopener">GitHub Releases</a>',
    'foot.privacy': 'No recopilamos datos personales. Tus notas se quedan en la carpeta que elijas.',
  },

  // Strings the page scripts build at runtime.
  ui: {
    languageMenu: 'Idioma',
    cardLinked: n => `Enlazada con <b>${n}</b> notas`,
    searchEmpty: 'Ninguna nota coincide. Prueba otra palabra u otro ámbito.',
    searchDemo: 'estrella',
  },

  // The constellation and the ⌘K demo. Same order in every locale; index 0 is the golden hub.
  notes: [
    { title: 'Inicio', path: 'Inicio.md', tags: ['índice'], text: 'La puerta de entrada: lo que tengo en mente, proyectos activos y plantillas a mano.' },
    { title: '2026-11-29', path: 'Diario/2026-11-29.md', tags: ['diario'], text: 'Organicé el viaje a ver estrellas y, de paso, enlacé tres notas antiguas.' },
    { title: 'Viaje a ver estrellas', path: 'Viajes/Viaje a ver estrellas.md', tags: ['viajes', 'estrellas'], text: 'Terminar el capítulo de lentes gravitacionales antes de salir y repasar la ruta con Mei.' },
    { title: 'Registro de lecturas', path: 'Lectura/Registro de lecturas.md', tags: ['lectura'], text: 'Tres libros terminados este mes y la frase de cada uno que vale la pena guardar.' },
    { title: 'Lentes gravitacionales', path: 'Lectura/Lentes gravitacionales.md', tags: ['astronomía', 'lectura'], text: 'Los cuerpos masivos curvan la luz que pasa cerca: las galaxias lejanas se amplían y se estiran en arcos.' },
    { title: 'Cliente A', path: 'Proyectos/Cliente A.md', tags: ['proyectos/cliente-a'], text: 'Fase dos: exportar a PDF, etiquetar en lote y funcionar sin conexión.' },
    { title: 'Revisión semanal', path: 'Revisiones/Revisión semanal.md', tags: ['revisión'], text: 'Nueve notas escritas esta semana, catorce enlaces nuevos y dos etiquetas obsoletas fuera.' },
    { title: 'Bandeja de ideas', path: 'Bandeja de ideas.md', tags: ['ideas'], text: 'La búsqueda como pozo gravitatorio: cuanto más escribes, más cerca caen los resultados.' },
    { title: 'Reunión 27-11', path: 'Proyectos/Reunión 27-11.md', tags: ['proyectos/cliente-a', 'reuniones'], text: 'Entrega confirmada para el 18 de diciembre; revisión de diseño la semana que viene.' },
    { title: 'Hoja de ruta', path: 'Proyectos/Hoja de ruta.md', tags: ['planes'], text: 'T1: primero la nueva vista local del grafo; después, móvil.' },
    { title: 'Subrayados', path: 'Lectura/Subrayados.md', tags: ['lectura'], text: 'Las buenas frases llegan aquí primero y luego se enlazan a sus notas.' },
    { title: 'Plan de escritura', path: 'Plan de escritura.md', tags: ['escritura'], text: 'Al menos un texto largo por semana, con temas sacados de los subrayados.' },
    { title: 'Aprendiendo Rust', path: 'Aprendizaje/Aprendiendo Rust.md', tags: ['aprendizaje'], text: 'Propiedad, préstamos y tiempos de vida: una semana con el libro oficial.' },
    { title: 'Itinerario por Kioto', path: 'Viajes/Itinerario por Kioto.md', tags: ['viajes'], text: 'Día tres: el Camino del Filósofo y luego un lugar oscuro para ver las estrellas.' },
    { title: 'Equipo fotográfico', path: 'Fotografía/Equipo fotográfico.md', tags: ['fotografía'], text: '14 mm f/1.8, un seguidor de estrellas, dos baterías de repuesto y una linterna frontal roja.' },
    { title: 'Plantilla diaria', path: 'Plantillas/Diario.md', tags: ['plantillas'], text: '{{date}} {{weekday}}: las tres cosas que importan hoy.' },
    { title: 'Metas del año', path: 'Metas del año.md', tags: ['planes', 'fotografía'], text: 'Leer 24 libros y fotografiar un arco completo de la Vía Láctea.' },
    { title: 'Cielos oscuros', path: 'Viajes/Cielos oscuros.md', tags: ['viajes', 'estrellas'], text: 'Reservas de clase Bortle uno y dos, ideales para fotografiar la Vía Láctea.' },
  ],

  // The sample vault in the page's Nolora window.
  notebook: {
    ui: {
      library: 'Biblioteca de ejemplo', words: n => `${n} palabras`, source: 'Fuente', preview: 'Vista previa',
      readOnly: 'Ejemplo de solo lectura', closeTab: name => `Cerrar ${name}`, close: 'Cerrar la pestaña actual', minimize: 'Minimizar',
      zoom: 'Ampliar ventana', unzoom: 'Restaurar ventana', sidebar: 'Mostrar u ocultar la barra lateral', empty: 'Ninguna nota abierta',
      emptyHint: 'Elige una en la barra lateral.', clearFilter: 'Quitar el filtro de etiqueta', hint: 'Elige una nota a la izquierda para ver cómo se muestra',
      hintNarrow: 'Toca el botón de la barra lateral para ver todas las notas', restore: 'Haz clic para restaurar la ventana', root: 'Biblioteca',
      kinds: { text: 'Texto', math: 'Fórmulas', board: 'Lienzo', mind: 'Mapa mental', flow: 'Diagrama de flujo', data: 'Vista de datos', code: 'Código', daily: 'Diario' },
    },
    folders: { writing: 'Escritura', math: 'Matemáticas', board: 'Lienzo', mind: 'Mapas mentales', flow: 'Diagramas de flujo', data: 'Vistas de datos', code: 'Código', daily: 'Diario' },
    names: {
      welcome: 'Bienvenida', trip: 'Viaje a ver estrellas', quotes: 'Notas de lectura', lensing: 'Lentes gravitacionales', orbits: 'Guía rápida de órbitas',
      route: 'Noche de estrellas', method: 'Cómo tomo notas', review: 'Revisión semanal', books: 'Lista de lectura', release: 'Tablero de lanzamientos',
      snippets: 'Fragmentos de código', today: '2026-11-29',
    },
    tags: {
      index: 'índice', travel: 'viajes', stars: 'estrellas', reading: 'lectura', astronomy: 'astronomía',
      method: 'método', review: 'revisión', project: 'proyecto', dev: 'desarrollo', daily: 'diario',
    },
    board: {
      window: 'Ventana ideal 21:30 – 22:40', camp: 'Campamento 19:00', drive: '40 min de subida', sky: '¿Nubes < 30 %?',
      peak: 'Cumbre 21:30 · Vía Láctea', kit: 'Linterna frontal roja\nBaterías de repuesto ×2\nTermo', moon: 'La luna sale a las 22:40,\nuna hora de margen',
      yes: 'sí', no: 'no, otra noche',
    },
    mind: {
      root: 'Segundo cerebro',
      collect: 'Capturar', collectItems: ['Notas rápidas', 'Recortes web', 'Plantilla diaria'],
      organize: 'Organizar', organizeItems: ['Carpetas', 'Etiquetas anidadas', 'Favoritos'],
      link: 'Enlazar', linkItems: ['Enlaces wiki [[ ]]', 'Retroenlaces', 'Mapa estelar'],
      review: 'Revisar', reviewItems: ['Revisión semanal', 'Historial de versiones'],
    },
    flow: {
      start: 'Domingo por la noche', open: 'Abrir las notas diarias de la semana', check: '¿Menciones sin enlazar?', link: 'Enlazarlas desde Retroenlaces',
      write: 'Escribir tres líneas', end: 'Listo', yes: 'sí', no: 'no',
    },
    books: {
      fields: { title: 'Título', author: 'Autor', status: 'Estado', rating: 'Valoración', finished: 'Terminado' },
      status: { want: 'Por leer', reading: 'Leyendo', done: 'Leído' },
      views: { grid: 'Tabla', kanban: 'Kanban', gallery: 'Galería', calendar: 'Calendario' },
      items: [
        ['Un punto azul pálido', 'Carl Sagan'],
        ['Historia del tiempo', 'Stephen Hawking'],
        ['Astrofísica para gente con prisas', 'Neil deGrasse Tyson'],
        ['Una breve historia de casi todo', 'Bill Bryson'],
        ['Cosmos', 'Carl Sagan'],
        ['El problema de los tres cuerpos', 'Liu Cixin'],
      ],
    },
    release: {
      fields: { title: 'Tarea', stage: 'Etapa', area: 'Área' },
      stages: { todo: 'Pendiente', doing: 'En curso', shipped: 'Publicado' },
      views: { kanban: 'Kanban', grid: 'Tabla' },
      items: [
        ['Vista local del mapa estelar', 'Grafo'],
        ['Encabezados al exportar a PDF', 'Exportación'],
        ['Guías de alineación en el lienzo', 'Lienzo'],
        ['Siete idiomas de interfaz', 'i18n'],
        ['Copias de seguridad programadas', 'Almacenamiento'],
        ['Lectura en el móvil', 'Plataforma'],
      ],
    },
    // Note bodies in Markdown. `blk` is the serialised block for notes that hold one.
    bodies: {
      welcome: N => `# Te damos la bienvenida a la biblioteca de ejemplo

Cada carpeta de la izquierda guarda un tipo de nota. Abre una para ver cómo la muestra Nolora. **Fuente**, abajo a la derecha, enseña cómo queda en el disco: un simple archivo \`.md\`.

- [[${N.route}]] Lienzo: notas adhesivas, formas, conectores y trazos a mano
- [[${N.method}]] Mapa mental, desplegado a ambos lados
- [[${N.lensing}]] LaTeX en línea y en bloque
- [[${N.review}]] Diagrama de flujo
- [[${N.books}]] Una tabla, cuatro vistas
- [[${N.snippets}]] Resaltado de código
`,
      trip: N => `# Viaje a ver estrellas

Primero leer [[${N.lensing}]] y después repasar la [[${N.route}|ruta]] con **Mei**.

- [x] Reservar el campamento de cielo oscuro
- [ ] Preparar el trípode y las baterías de repuesto
- [ ] Descargar un mapa estelar sin conexión

> La Vía Láctea luce mejor después de las diez, y la luna no sale hasta las 22:40.

| Hora | Plan |
| --- | --- |
| 19:00 | Llegar al campamento y montar la tienda |
| 21:30 | En la cima, empezar a fotografiar |
| 23:30 | Bajar |
`,
      quotes: N => `# Notas de lectura

> Desde este lejano punto de vista, puede que la Tierra no parezca tener ningún interés especial.
>
> Eso es aquí. Eso es nuestro hogar. Eso somos nosotros.

Copiado mientras leía *Un punto azul pálido*. La idea va a la rama «Revisar» de [[${N.method}]].

---

1. Escribir es la manera de terminar de pensar
2. Los enlaces se parecen más a la memoria que las carpetas
3. Cada relectura es un libro distinto
`,
      lensing: () => `# Lentes gravitacionales

Los cuerpos masivos curvan la luz que pasa cerca. Cuando fuente, lente y observador se alinean, la imagen se estira en un anillo cuyo radio angular es el ángulo de Einstein:

$$
\\theta_E = \\sqrt{\\frac{4GM}{c^2}\\,\\frac{D_{LS}}{D_L\\,D_S}}
$$

Fuera de esa línea, la ecuación de la lente indica dónde aparecen las imágenes:

$$
\\beta = \\theta - \\frac{\\theta_E^{2}}{\\theta}
$$

Las fórmulas también funcionan en línea: la luz que roza el Sol se desvía unos $\\alpha \\approx 1.75''$, y $E = mc^2$.
`,
      orbits: () => `# Guía rápida de órbitas

| Magnitud | Fórmula |
| --- | --- |
| Radio de Schwarzschild | $r_s = \\dfrac{2GM}{c^2}$ |
| Velocidad de escape | $v_e = \\sqrt{\\dfrac{2GM}{r}}$ |
| Tercera ley de Kepler | $T^2 \\propto a^3$ |

El periodo de una órbita de semieje mayor $a$ alrededor de una masa $M$:

$$
T = 2\\pi\\sqrt{\\frac{a^{3}}{GM}}
$$
`,
      route: (N, blk) => `# Noche de estrellas

Toda la velada en un solo lienzo: notas adhesivas, formas, conectores y trazos a mano, dentro de una única nota.

${blk}
`,
      method: (N, blk) => `# Cómo tomo notas

${blk}

Cada rama se puede plegar, cambiar de color o pasar a un diseño de un solo lado, de arriba abajo o en espina de pescado.
`,
      review: (N, blk) => `# Revisión semanal

Diez minutos cada domingo por la noche para enlazar las notas de la semana.

${blk}
`,
      books: (N, blk) => `# Lista de lectura

Un mismo conjunto de registros, visto como tabla, kanban, galería y calendario.

${blk}
`,
      release: (N, blk) => `# Tablero de lanzamientos

${blk}
`,
      snippets: () => `# Fragmentos de código

Cuenta los enlaces wiki de una nota:

${fence}rust
/// Cuenta los [[enlaces wiki]] de una nota
fn count_links(note: &str) -> usize {
    note.match_indices("[[").count()
}
${fence}

Encuentra todos los retroenlaces a una nota:

${fence}typescript
export function backlinks(notes: Note[], title: string) {
  const mark = \`[[\${title}]]\`;
  return notes.filter(note => note.body.includes(mark));
}
${fence}
`,
      today: N => `# Sábado, 29 de noviembre

## Tres cosas que importan hoy

- [x] Organizar el [[${N.trip}]]
- [x] Añadir las fórmulas a [[${N.lensing}]]
- [ ] Hacer la [[${N.review}]]

## Apuntes sueltos

Las nubes se despejaron antes de lo previsto. Mañana por la noche debería verse la Vía Láctea.
`,
    },
  },
};
