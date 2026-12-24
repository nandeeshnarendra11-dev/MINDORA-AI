// ---------------------------------------------------------------------------
// DEMO DATA - sample starter content for the personal study workspace.
// ---------------------------------------------------------------------------
import { daysFromToday } from '../utils/format.js';

const DAY = 86400000;
const HOUR = 3600000;
const ago = (days, hours = 0) => Date.now() - days * DAY - hours * HOUR;

/* ----------------------------- Documents ------------------------------ */
export function seedDocuments() {
  return [
    { id: 'doc-dbms-notes', title: 'DBMS Notes.pdf', subject: 'dbms', pages: 86, size: 4404019, updatedAt: ago(2), tags: ['normalization', 'sql', 'er-model'], source: 'demo' },
    { id: 'doc-dbms-lab', title: 'DBMS Lab Manual.pdf', subject: 'dbms', pages: 42, size: 2202009, updatedAt: ago(0, 3), tags: ['sql', 'lab', 'queries'], source: 'demo' },
    { id: 'doc-dbms-txn', title: 'Transactions & Concurrency.pdf', subject: 'dbms', pages: 28, size: 1468006, updatedAt: ago(5), tags: ['acid', 'transactions'], source: 'demo' },
    { id: 'doc-micro-u3', title: 'Microcontrollers Unit 3 Notes.pdf', subject: 'micro', pages: 64, size: 3774873, updatedAt: ago(1), tags: ['interrupts', 'timers', 'gpio'], source: 'demo' },
    { id: 'doc-micro-iface', title: 'Interfacing Cheat Sheet.pdf', subject: 'micro', pages: 12, size: 655360, updatedAt: ago(6), tags: ['uart', 'spi', 'i2c'], source: 'demo' },
    { id: 'doc-algo-m3', title: 'DAA Module 3 - Greedy & DP.pdf', subject: 'algo', pages: 38, size: 2936012, updatedAt: ago(3), tags: ['greedy', 'dp', 'complexity'], source: 'demo' },
    { id: 'doc-algo-sort', title: 'Sorting Algorithms Handout.pdf', subject: 'algo', pages: 18, size: 1004896, updatedAt: ago(9), tags: ['sorting', 'recurrences'], source: 'demo' },
    { id: 'doc-bio-u2', title: 'Biology for Engineers - Unit 2.pdf', subject: 'bio', pages: 52, size: 5347737, updatedAt: ago(4), tags: ['dna', 'enzymes', 'biosensors'], source: 'demo' },
  ];
}

/* ------------------------------- Tasks -------------------------------- */
export function seedTasks() {
  const t = (id, title, subject, priority, offset, done = false) => ({ id, title, subject, priority, due: daysFromToday(offset), done });
  return [
    t('task-1', 'Finish DBMS normalization worksheet', 'dbms', 'high', 1),
    t('task-2', 'Revise interrupts and timers notes', 'micro', 'medium', 2),
    t('task-3', 'Solve Module 3 greedy problems', 'algo', 'medium', 4),
    t('task-4', 'Read Biology Unit 2 summary', 'bio', 'low', 6),
    t('task-5', 'Prepare DBMS lab record', 'dbms', 'high', 8),
    t('task-6', 'Practice 10 Algorithms flashcards', 'algo', 'low', -1),
    t('task-7', 'Submit Microcontrollers assignment 2', 'micro', 'high', -3, true),
    t('task-8', 'Upload DBMS notes to MINDORA AI', 'dbms', 'low', -2, true),
  ];
}

/* ------------------------------ Activity ------------------------------ */
export function seedActivity() {
  return [
    { id: 'act-1', type: 'upload', text: 'Uploaded DBMS Lab Manual.pdf', ts: ago(0, 3) },
    { id: 'act-2', type: 'flashcards', text: 'Reviewed 12 DBMS flashcards', ts: ago(0, 5) },
    { id: 'act-3', type: 'task', text: 'Completed "Submit Microcontrollers assignment 2"', ts: ago(1) },
    { id: 'act-4', type: 'session', text: '45-minute study session on Algorithms', ts: ago(1, 4) },
    { id: 'act-5', type: 'quiz', text: 'Scored 4/5 in the Microcontrollers quiz', ts: ago(2) },
    { id: 'act-6', type: 'upload', text: 'Uploaded Sorting Algorithms Handout.pdf', ts: ago(3) },
  ];
}

/* ----------------------------- Flashcards ----------------------------- */
const card = (id, subject, front, back) => ({ id, subject, front, back, custom: false });

export const DEMO_FLASHCARDS = [
  card('fc-dbms-1', 'dbms', 'What is normalization?', 'Organising a database into tables to reduce redundancy and avoid update, insertion and deletion anomalies.'),
  card('fc-dbms-2', 'dbms', 'State the four ACID properties.', 'Atomicity, Consistency, Isolation, Durability.'),
  card('fc-dbms-3', 'dbms', 'When is a relation in 2NF?', 'When it is in 1NF and has no partial dependency: no non-prime attribute depends on only part of a candidate key.'),
  card('fc-dbms-4', 'dbms', 'What is a foreign key?', 'An attribute (or set of attributes) that refers to the primary key of another table, enforcing referential integrity.'),
  card('fc-dbms-5', 'dbms', 'DELETE vs TRUNCATE?', 'DELETE removes chosen rows (a WHERE clause is allowed). TRUNCATE removes all rows at once and takes no WHERE clause.'),
  card('fc-dbms-6', 'dbms', 'When is a relation in BCNF?', 'When, for every non-trivial functional dependency X -> Y, X is a super key.'),

  card('fc-micro-1', 'micro', 'Harvard vs von Neumann architecture?', 'Harvard uses separate memories and buses for instructions and data. Von Neumann uses one shared memory and bus.'),
  card('fc-micro-2', 'micro', 'What is an interrupt?', 'A signal that pauses the running program so the CPU can run an interrupt service routine, then resume.'),
  card('fc-micro-3', 'micro', 'What does PWM do?', 'Pulse-width modulation varies the duty cycle of a digital signal to control average power, e.g. motor speed or LED brightness.'),
  card('fc-micro-4', 'micro', 'Job of a watchdog timer?', 'It resets the microcontroller if the software fails to refresh it in time, recovering from hangs.'),
  card('fc-micro-5', 'micro', 'UART vs SPI?', 'UART is asynchronous (TX/RX, no clock line). SPI is synchronous: a clock line, data lines and chip select, and it is usually faster.'),
  card('fc-micro-6', 'micro', 'What does an ADC do?', 'It converts an analog voltage into a digital number. More bits of resolution means smaller steps.'),

  card('fc-algo-1', 'algo', 'Worst-case time of quicksort?', 'O(n^2), when pivots split the array badly. The average case is O(n log n).'),
  card('fc-algo-2', 'algo', 'Two properties needed for dynamic programming?', 'Optimal substructure and overlapping subproblems.'),
  card('fc-algo-3', 'algo', 'What is a greedy algorithm?', 'It builds a solution step by step, always taking the locally best choice, hoping to reach a global optimum.'),
  card('fc-algo-4', 'algo', 'Time complexity of binary search?', 'O(log n), on a sorted array.'),
  card('fc-algo-5', 'algo', 'Limitation of Dijkstra\'s algorithm?', 'It does not give correct results when edges have negative weights.'),
  card('fc-algo-6', 'algo', 'Merge sort time and extra space?', 'O(n log n) time and O(n) extra space.'),

  card('fc-bio-1', 'bio', 'State the central dogma.', 'DNA -> RNA -> protein (transcription, then translation).'),
  card('fc-bio-2', 'bio', 'What do enzymes do?', 'They are biological catalysts that lower the activation energy of reactions.'),
  card('fc-bio-3', 'bio', 'What is ATP?', 'Adenosine triphosphate, the main energy currency of the cell.'),
  card('fc-bio-4', 'bio', 'What is a biosensor?', 'A device that combines a biological recognition element with a transducer to detect a substance, e.g. a glucose meter.'),
  card('fc-bio-5', 'bio', 'What is biomimetics?', 'Designing materials, machines or systems inspired by nature, e.g. Velcro inspired by burrs.'),
  card('fc-bio-6', 'bio', 'How do DNA bases pair?', 'A pairs with T and G pairs with C, joined by hydrogen bonds.'),
];

/* ------------------------------- Quizzes ------------------------------ */
const q = (question, options, answer, explain) => ({ question, options, answer, explain });

export const QUIZZES = [
  {
    id: 'quiz-dbms', subject: 'dbms', title: 'DBMS fundamentals', minutes: 4,
    questions: [
      q('Which normal form removes partial dependencies?', ['1NF', '2NF', '3NF', 'BCNF'], 1, '2NF requires that no non-prime attribute depends on only part of a candidate key.'),
      q('Which SQL clause filters groups after GROUP BY?', ['WHERE', 'HAVING', 'ORDER BY', 'LIMIT'], 1, 'WHERE filters rows before grouping. HAVING filters the groups.'),
      q('The "I" in ACID stands for:', ['Integrity', 'Isolation', 'Indexing', 'Idempotence'], 1, 'Isolation: concurrent transactions do not see each other\'s partial work.'),
      q('Which key refers to the primary key of another table?', ['Primary key', 'Foreign key', 'Candidate key', 'Super key'], 1, 'A foreign key links a row to the primary key of a referenced table.'),
      q('Which of these is a DDL command?', ['SELECT', 'INSERT', 'ALTER', 'UPDATE'], 2, 'DDL defines structure (CREATE, ALTER, DROP). SELECT, INSERT and UPDATE work with data.'),
    ],
  },
  {
    id: 'quiz-micro', subject: 'micro', title: 'Microcontroller basics', minutes: 4,
    questions: [
      q('Which architecture uses separate buses for code and data?', ['Von Neumann', 'Harvard', 'Cache-only', 'Superscalar'], 1, 'Harvard architecture keeps instruction and data paths separate.'),
      q('A watchdog timer helps recover from:', ['Overheating', 'Software lock-ups', 'Low battery', 'Noisy sensors'], 1, 'If the software hangs and stops refreshing it, the watchdog resets the chip.'),
      q('Which peripheral turns a sensor voltage into a number?', ['DAC', 'ADC', 'PWM', 'UART'], 1, 'An ADC (analog-to-digital converter) samples a voltage and outputs a digital value.'),
      q('Which of these uses a shared clock line?', ['UART', 'SPI', 'RS-232', 'CAN'], 1, 'SPI is synchronous and has a dedicated clock line.'),
      q('What is the purpose of an ISR?', ['Handle an interrupt', 'Initialise memory', 'Erase flash', 'Compile code'], 0, 'An interrupt service routine runs when an interrupt fires, then control returns to the main program.'),
    ],
  },
  {
    id: 'quiz-algo', subject: 'algo', title: 'Algorithms and complexity', minutes: 5,
    questions: [
      q('Binary search runs in:', ['O(n)', 'O(log n)', 'O(n log n)', 'O(1)'], 1, 'Each step halves the search range, so it takes O(log n) comparisons.'),
      q('Which technique relies on overlapping subproblems?', ['Greedy', 'Divide and conquer', 'Dynamic programming', 'Backtracking'], 2, 'Dynamic programming stores answers to repeated subproblems.'),
      q('Merge sort\'s worst-case time is:', ['O(n^2)', 'O(n log n)', 'O(log n)', 'O(n)'], 1, 'Merge sort always splits in half and merges in linear time: O(n log n).'),
      q('Which algorithm grows a minimum spanning tree from a start vertex?', ['Kruskal\'s', 'Prim\'s', 'Dijkstra\'s', 'Floyd\'s'], 1, 'Prim\'s algorithm repeatedly adds the cheapest edge leaving the tree.'),
      q('Which algorithm fails with negative edge weights?', ['Dijkstra\'s', 'Bellman-Ford', 'Floyd-Warshall', 'Topological sort'], 0, 'Dijkstra\'s assumes that finalised distances cannot improve, which breaks with negative edges.'),
    ],
  },
  {
    id: 'quiz-bio', subject: 'bio', title: 'Biology for engineers', minutes: 4,
    questions: [
      q('Which molecule carries genetic information in most organisms?', ['ATP', 'DNA', 'Glucose', 'Lipid'], 1, 'DNA stores the genetic code.'),
      q('Enzymes speed up reactions by:', ['Raising temperature', 'Lowering activation energy', 'Adding energy', 'Consuming the substrate'], 1, 'Enzymes are catalysts: they lower the activation energy.'),
      q('Making RNA from a DNA template is called:', ['Translation', 'Replication', 'Transcription', 'Mutation'], 2, 'Transcription copies DNA into RNA. Translation turns RNA into protein.'),
      q('A glucose meter is an example of a:', ['Biosensor', 'Bioreactor', 'Biofuel', 'Biopolymer'], 0, 'It pairs a biological element (an enzyme) with a transducer.'),
      q('Which base pairs with guanine in DNA?', ['Adenine', 'Thymine', 'Cytosine', 'Uracil'], 2, 'G pairs with C; A pairs with T.'),
    ],
  },
];

/* ------------------------- Assistant sample answers -------------------- */
export const SUGGESTED_QUESTIONS = [
  'Summarize the main concepts in my active notebook.',
  'Explain the key terms with clear examples.',
  'What are the most important takeaways to review first?',
  'Create a quick study outline from my selected sources.',
];

const SAMPLE_ANSWERS = [
  {
    keywords: ['normaliz', 'normalis', 'normal form'],
    answer: [
      'Normalization is the process of organising a relational database so each fact is stored in one place. It cuts redundancy and prevents update, insertion and deletion anomalies.',
      'It is applied in stages: 1NF keeps values atomic, 2NF removes partial dependencies, 3NF removes transitive dependencies, and BCNF requires every determinant to be a super key.',
    ],
    sources: [
      { doc: 'DBMS Notes.pdf', page: 12, snippet: 'Normalization and the problems of redundancy.' },
      { doc: 'DBMS Notes.pdf', page: 14, snippet: 'Normal forms from 1NF to BCNF.' },
    ],
  },
  {
    keywords: ['acid', 'transaction'],
    answer: [
      'A transaction is a unit of work that must either finish completely or not happen at all. The ACID properties describe how a database keeps that promise.',
    ],
    bullets: [
      'Atomicity: every step commits, or none does.',
      'Consistency: a transaction moves the database from one valid state to another.',
      'Isolation: concurrent transactions do not see each other\'s partial work.',
      'Durability: committed changes survive crashes.',
    ],
    sources: [{ doc: 'Transactions & Concurrency.pdf', page: 3, snippet: 'ACID properties of transactions.' }],
  },
  {
    keywords: ['key concept', 'dbms notes', 'summar'],
    answer: ['These are the main ideas a set of DBMS notes usually builds on:'],
    bullets: [
      'ER modelling: entities, attributes and relationships.',
      'Relational model: tables, keys and integrity constraints.',
      'SQL: DDL, DML and joins.',
      'Normalization: 1NF to BCNF.',
      'Transactions: ACID and concurrency control.',
    ],
    sources: [
      { doc: 'DBMS Notes.pdf', page: 4, snippet: 'Overview of the relational model.' },
      { doc: 'DBMS Notes.pdf', page: 12, snippet: 'Normalization.' },
    ],
  },
  {
    keywords: ['interrupt', 'isr'],
    answer: [
      'An interrupt is a signal that tells the processor to pause what it is doing, run a small routine called an interrupt service routine (ISR), and then resume the original program.',
      'Interrupts let a microcontroller react to timers, buttons or incoming data without constantly polling for them.',
    ],
    sources: [{ doc: 'Microcontrollers Unit 3 Notes.pdf', page: 21, snippet: 'Interrupt handling and the ISR.' }],
  },
];

export function findSampleAnswer(question) {
  const text = question.toLowerCase();
  const hit = SAMPLE_ANSWERS.find((s) => s.keywords.some((k) => text.includes(k)));
  if (hit) return { answer: hit.answer, bullets: hit.bullets ?? [], sources: hit.sources };
  return {
    answer: [
      'MINDORA AI is running in demo mode, so it only has a few pre-written sample answers and cannot read your documents yet.',
      'Try one of the suggested questions, or upload a PDF to ask about your own notes.',
    ],
    bullets: [],
    sources: [],
  };
}

/* ----------------------------- Notebooks ------------------------------ */
export function seedNotebooks() {
  return [
    {
      id: 'nb-dbms',
      title: 'DBMS & SQL Systems',
      subject: 'dbms',
      description: 'Normalization, relational algebra, SQL queries, and ACID transactions.',
      docIds: ['doc-dbms-notes', 'doc-dbms-lab', 'doc-dbms-txn'],
      deselectedDocIds: [],
      activeThreadId: 'thr-dbms-1',
      pinned: true,
      createdAt: ago(5),
      updatedAt: ago(0, 2),
      lastAccessedAt: ago(0, 2),
    },
    {
      id: 'nb-micro',
      title: 'Microcontrollers & Embedded',
      subject: 'micro',
      description: 'Interrupts, timers, GPIO, UART/SPI/I2C serial interfacing.',
      docIds: ['doc-micro-u3', 'doc-micro-iface'],
      deselectedDocIds: [],
      activeThreadId: 'thr-micro-1',
      pinned: false,
      createdAt: ago(6),
      updatedAt: ago(1),
      lastAccessedAt: ago(1),
    },
    {
      id: 'nb-algo',
      title: 'Algorithms & Complexity',
      subject: 'algo',
      description: 'Greedy strategies, dynamic programming, sorting, and recurrences.',
      docIds: ['doc-algo-m3', 'doc-algo-sort'],
      deselectedDocIds: [],
      activeThreadId: 'thr-algo-1',
      pinned: false,
      createdAt: ago(9),
      updatedAt: ago(3),
      lastAccessedAt: ago(3),
    },
    {
      id: 'nb-bio',
      title: 'Biology for Engineers',
      subject: 'bio',
      description: 'DNA structure, enzymes, biosensors, and biomimetic design.',
      docIds: ['doc-bio-u2'],
      deselectedDocIds: [],
      activeThreadId: 'thr-bio-1',
      pinned: false,
      createdAt: ago(8),
      updatedAt: ago(4),
      lastAccessedAt: ago(4),
    },
  ];
}

export function seedThreads() {
  return [
    {
      id: 'thr-dbms-1',
      notebookId: 'nb-dbms',
      title: 'Normalization & ACID overview',
      createdAt: ago(0, 4),
      updatedAt: ago(0, 2),
      messages: [
        { role: 'user', text: 'Explain the key normalization stages and ACID properties in my DBMS notes.', ts: ago(0, 4) },
        {
          role: 'assistant',
          kind: 'ai-general',
          heading: 'Relational Normalization & Transaction Guarantees',
          answer: [
            'Normalization structures relational tables so each fact lives in one place, removing insertion, update, and deletion anomalies.',
            'Together with the four ACID transaction guarantees, these principles keep relational databases accurate even under concurrent workloads.',
          ],
          bullets: [
            '1NF: Atomic attribute values with no repeating groups.',
            '2NF: Every non-prime attribute depends on the whole candidate key.',
            '3NF & BCNF: Removes transitive dependencies so every determinant is a super key.',
            'ACID: Atomicity, Consistency, Isolation, and Durability protect concurrent transactions.',
          ],
          sources: [
            { doc: 'DBMS Notes.pdf', page: 12, snippet: 'Normal forms from 1NF to BCNF.' },
            { doc: 'Transactions & Concurrency.pdf', page: 3, snippet: 'ACID properties of transactions.' },
          ],
          ts: ago(0, 2),
        },
      ],
    },
    {
      id: 'thr-dbms-2',
      notebookId: 'nb-dbms',
      title: 'SQL HAVING vs WHERE clause',
      createdAt: ago(2),
      updatedAt: ago(2),
      messages: [
        { role: 'user', text: 'When should I use HAVING instead of WHERE in SQL?', ts: ago(2) },
        {
          role: 'assistant',
          kind: 'ai-general',
          heading: 'Filtering Rows vs. Filtering Groups',
          answer: [
            'Use WHERE to filter individual rows before grouping takes place, and use HAVING to filter aggregated groups produced by GROUP BY.',
          ],
          bullets: [
            'WHERE runs before GROUP BY and cannot reference aggregate functions like COUNT() or AVG().',
            'HAVING runs after GROUP BY and filters groups using aggregate conditions.',
          ],
          sources: [{ doc: 'DBMS Lab Manual.pdf', page: 18, snippet: 'Aggregate queries with GROUP BY and HAVING.' }],
          ts: ago(2),
        },
      ],
    },
    {
      id: 'thr-micro-1',
      notebookId: 'nb-micro',
      title: 'Interrupts & ISR execution flow',
      createdAt: ago(1, 2),
      updatedAt: ago(1),
      messages: [
        { role: 'user', text: 'How does a microcontroller handle an interrupt?', ts: ago(1, 2) },
        {
          role: 'assistant',
          kind: 'ai-general',
          heading: 'Interrupt Service Routine (ISR) Lifecycle',
          answer: [
            'When an interrupt flag triggers, the CPU completes the current instruction, saves the program counter and status context on the stack, and jumps to the Interrupt Service Routine (ISR).',
          ],
          bullets: [
            'Keep ISRs short and non-blocking so real-time timing stays predictable.',
            'Restore saved context via RETI so main execution resumes cleanly.',
          ],
          sources: [{ doc: 'Microcontrollers Unit 3 Notes.pdf', page: 21, snippet: 'Interrupt handling and the ISR.' }],
          ts: ago(1),
        },
      ],
    },
    {
      id: 'thr-algo-1',
      notebookId: 'nb-algo',
      title: 'Greedy vs Dynamic Programming',
      createdAt: ago(3, 1),
      updatedAt: ago(3),
      messages: [],
    },
    {
      id: 'thr-bio-1',
      notebookId: 'nb-bio',
      title: 'Enzyme kinetics & biosensors',
      createdAt: ago(4, 1),
      updatedAt: ago(4),
      messages: [],
    },
  ];
}
