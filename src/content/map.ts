// The curriculum map: every subconcept of both tracks, by tier and pattern, lowest tier first.
// Names and ids follow CURRICULUM.md. A subconcept listed here need not have content yet.
import type { Tier, Track } from "./schema";

export interface MapSubconcept {
  /** Dotted path of slugs: track, pattern, subconcept. */
  id: string;
  name: string;
}

export interface MapPattern {
  name: string;
  subconcepts: MapSubconcept[];
}

export interface MapTier {
  tier: Tier;
  patterns: MapPattern[];
}

export const CURRICULUM_MAP: Record<Track, MapTier[]> = {
  dsa: [
    {
      tier: "bronze",
      patterns: [
        {
          name: "Values and Control Flow",
          subconcepts: [
            {
              id: "dsa.values-and-control-flow.values-types-and-operators",
              name: "Values, Operators and Conditionals",
            },
            {
              id: "dsa.values-and-control-flow.loops-and-accumulators",
              name: "Loops and Accumulators",
            },
          ],
        },
        {
          name: "Sequences",
          subconcepts: [
            {
              id: "dsa.sequences.lists-and-tuples",
              name: "Strings, Lists and Tuples",
            },
            {
              id: "dsa.sequences.mutability-and-aliasing",
              name: "Mutability and Aliasing",
            },
          ],
        },
        {
          name: "Functions",
          subconcepts: [
            {
              id: "dsa.functions.functions-and-scope",
              name: "Functions and Scope",
            },
            {
              id: "dsa.functions.reading-errors",
              name: "Reading Errors",
            },
          ],
        },
        {
          name: "Lookup Structures",
          subconcepts: [
            {
              id: "dsa.lookup-structures.dictionaries-and-sets",
              name: "Dictionaries and Sets",
            },
          ],
        },
      ],
    },
    {
      tier: "silver",
      patterns: [
        {
          name: "Python in Depth",
          subconcepts: [
            {
              id: "dsa.python-in-depth.memory-model-and-call-frames",
              name: "Memory Model, Frames and Copying",
            },
            {
              id: "dsa.python-in-depth.comprehensions-and-iteration-tools",
              name: "Comprehensions and Iteration Tools",
            },
          ],
        },
        {
          name: "Object-Oriented Programming",
          subconcepts: [
            {
              id: "dsa.object-oriented-programming.classes-and-instances",
              name: "Classes, Instances and Special Methods",
            },
            {
              id: "dsa.object-oriented-programming.encapsulation-and-invariants",
              name: "Encapsulation and Invariants",
            },
            {
              id: "dsa.object-oriented-programming.inheritance-and-overriding",
              name: "Inheritance and Polymorphism",
            },
          ],
        },
        {
          name: "Abstract Data Types",
          subconcepts: [
            {
              id: "dsa.abstract-data-types.stack-and-queue-adts",
              name: "Stack and Queue ADTs",
            },
            {
              id: "dsa.abstract-data-types.exceptions",
              name: "Exceptions",
            },
          ],
        },
        {
          name: "Efficiency",
          subconcepts: [
            {
              id: "dsa.efficiency.big-o-from-code-structure",
              name: "Big-O from Code Structure",
            },
          ],
        },
      ],
    },
    {
      tier: "gold",
      patterns: [
        {
          name: "Searching and Sorting",
          subconcepts: [
            {
              id: "dsa.searching-and-sorting.binary-search-basics",
              name: "Binary Search Basics",
            },
            {
              id: "dsa.searching-and-sorting.elementary-sorting",
              name: "Elementary Sorting",
            },
          ],
        },
        {
          name: "Arrays",
          subconcepts: [
            {
              id: "dsa.arrays.hash-tracking",
              name: "Hash Tracking",
            },
            {
              id: "dsa.arrays.frequency-counting",
              name: "Frequency Counting",
            },
            {
              id: "dsa.arrays.complement-and-index-lookup",
              name: "Complement and Index Lookup",
            },
          ],
        },
        {
          name: "Two Pointers",
          subconcepts: [
            {
              id: "dsa.two-pointers.converging-pointers",
              name: "Converging Pointers",
            },
            {
              id: "dsa.two-pointers.read-and-write-pointers",
              name: "Read and Write Pointers",
            },
          ],
        },
        {
          name: "Linked Lists",
          subconcepts: [
            {
              id: "dsa.linked-lists.traversal-and-deletion",
              name: "Traversal and Rewiring",
            },
            {
              id: "dsa.linked-lists.fast-and-slow-pointers",
              name: "Fast and Slow Pointers",
            },
          ],
        },
        {
          name: "Stacks",
          subconcepts: [
            {
              id: "dsa.stacks.stack-matching",
              name: "Stack Matching and Evaluation",
            },
          ],
        },
        {
          name: "Program Structure",
          subconcepts: [
            {
              id: "dsa.program-structure.modules-and-imports",
              name: "Modules and Imports",
            },
          ],
        },
      ],
    },
    {
      tier: "platinum",
      patterns: [
        {
          name: "Recursion",
          subconcepts: [
            {
              id: "dsa.recursion.recursion-fundamentals",
              name: "Recursion Fundamentals",
            },
            {
              id: "dsa.recursion.divide-and-conquer-sorting",
              name: "Sorting and Sort-First Problems",
            },
          ],
        },
        {
          name: "Binary Trees",
          subconcepts: [
            {
              id: "dsa.binary-trees.tree-traversals",
              name: "Tree Traversals",
            },
            {
              id: "dsa.binary-trees.dfs-return-values",
              name: "DFS Return Values",
            },
            {
              id: "dsa.binary-trees.dfs-passing-values-down",
              name: "DFS Passing Values Down",
            },
            {
              id: "dsa.binary-trees.binary-search-trees",
              name: "Binary Search Trees",
            },
            {
              id: "dsa.binary-trees.level-order-bfs",
              name: "Level-Order BFS",
            },
          ],
        },
        {
          name: "Array Patterns",
          subconcepts: [
            {
              id: "dsa.array-patterns.prefix-sums",
              name: "Prefix Sums",
            },
            {
              id: "dsa.array-patterns.fixed-length-sliding-window",
              name: "Fixed-Length Sliding Window",
            },
            {
              id: "dsa.array-patterns.single-pass-greedy",
              name: "Single-Pass Greedy",
            },
            {
              id: "dsa.array-patterns.heap-basics",
              name: "Heaps and Top K",
            },
          ],
        },
      ],
    },
    {
      tier: "diamond",
      patterns: [
        {
          name: "Two Pointers and Windows",
          subconcepts: [
            {
              id: "dsa.two-pointers-and-windows.variable-length-sliding-window",
              name: "Variable-Length Sliding Window",
            },
          ],
        },
        {
          name: "Intervals",
          subconcepts: [
            {
              id: "dsa.intervals.sort-and-merge",
              name: "Interval Merging and Scheduling",
            },
          ],
        },
        {
          name: "Stacks",
          subconcepts: [
            {
              id: "dsa.stacks.monotonic-stack",
              name: "Monotonic Stack",
            },
          ],
        },
        {
          name: "Binary Search",
          subconcepts: [
            {
              id: "dsa.binary-search.rotated-and-peaked-arrays",
              name: "Binary Search Beyond a Sorted Array",
            },
          ],
        },
        {
          name: "Grids",
          subconcepts: [
            {
              id: "dsa.grids.grid-flood-fill",
              name: "Grid Traversal",
            },
          ],
        },
        {
          name: "Matrices",
          subconcepts: [
            {
              id: "dsa.matrices.matrix-index-manipulation",
              name: "Matrix Index Manipulation",
            },
          ],
        },
        {
          name: "Prefix Sums",
          subconcepts: [
            {
              id: "dsa.prefix-sums.prefix-sum-with-a-hash-map",
              name: "Prefix Sum with a Hash Map",
            },
          ],
        },
        {
          name: "Dynamic Programming",
          subconcepts: [
            {
              id: "dsa.dynamic-programming.one-dimensional-dp",
              name: "One-Dimensional DP",
            },
          ],
        },
      ],
    },
    {
      tier: "master",
      patterns: [
        {
          name: "Graphs",
          subconcepts: [
            {
              id: "dsa.graphs.adjacency-list-traversal",
              name: "Graph Traversal and Connectivity",
            },
            {
              id: "dsa.graphs.topological-sort",
              name: "Topological Sort",
            },
            {
              id: "dsa.graphs.weighted-shortest-paths",
              name: "Weighted Shortest Paths",
            },
          ],
        },
        {
          name: "Backtracking",
          subconcepts: [
            {
              id: "dsa.backtracking.subsets-and-combinations",
              name: "Backtracking",
            },
          ],
        },
        {
          name: "Dynamic Programming",
          subconcepts: [
            {
              id: "dsa.dynamic-programming.decision-dp-on-a-sequence",
              name: "Decision DP on a Sequence",
            },
            {
              id: "dsa.dynamic-programming.grid-dp",
              name: "Two-Dimensional DP",
            },
            {
              id: "dsa.dynamic-programming.knapsack-dp",
              name: "Knapsack DP",
            },
          ],
        },
        {
          name: "Greedy",
          subconcepts: [
            {
              id: "dsa.greedy.reach-and-partition-greedy",
              name: "Reach and Partition Greedy",
            },
          ],
        },
        {
          name: "Tries",
          subconcepts: [
            {
              id: "dsa.tries.prefix-trees",
              name: "Prefix Trees",
            },
          ],
        },
        {
          name: "Heaps",
          subconcepts: [
            {
              id: "dsa.heaps.heap-scheduling-and-k-way-merge",
              name: "Heap Scheduling and K-Way Merge",
            },
          ],
        },
        {
          name: "Design",
          subconcepts: [
            {
              id: "dsa.design.composite-data-structure-design",
              name: "Composite Data Structure Design",
            },
          ],
        },
      ],
    },
    {
      tier: "challenger",
      patterns: [
        {
          name: "One Pattern at Its Limit",
          subconcepts: [
            {
              id: "dsa.one-pattern-at-its-limit.hard-windows-and-two-pointers",
              name: "Hard Windows and Two Pointers",
            },
            {
              id: "dsa.one-pattern-at-its-limit.hard-stacks",
              name: "Hard Stacks",
            },
            {
              id: "dsa.one-pattern-at-its-limit.hard-heaps-and-lists",
              name: "Hard Heaps and Lists",
            },
          ],
        },
        {
          name: "Two Patterns Combined",
          subconcepts: [
            {
              id: "dsa.two-patterns-combined.hard-binary-search",
              name: "Hard Binary Search",
            },
            {
              id: "dsa.two-patterns-combined.hard-graph-search",
              name: "Hard Graph Search",
            },
            {
              id: "dsa.two-patterns-combined.hard-backtracking-and-tries",
              name: "Hard Backtracking and Tries",
            },
            {
              id: "dsa.two-patterns-combined.hard-trees",
              name: "Hard Trees",
            },
          ],
        },
        {
          name: "Hard DP, Hard Design and Speed",
          subconcepts: [
            {
              id: "dsa.hard-dp-hard-design-and-speed.hard-dynamic-programming",
              name: "Hard Dynamic Programming",
            },
            {
              id: "dsa.hard-dp-hard-design-and-speed.hard-design",
              name: "Hard Design",
            },
            {
              id: "dsa.hard-dp-hard-design-and-speed.speed-rounds",
              name: "Speed Rounds",
            },
          ],
        },
      ],
    },
  ],
  "system-design": [
    {
      tier: "gold",
      patterns: [
        {
          name: "Networking Fundamentals",
          subconcepts: [
            {
              id: "system-design.networking-fundamentals.request-lifecycle",
              name: "Request Lifecycle and Transport",
            },
            {
              id: "system-design.networking-fundamentals.http-semantics",
              name: "HTTP Semantics",
            },
          ],
        },
        {
          name: "API Design",
          subconcepts: [
            {
              id: "system-design.api-design.rest-resource-design",
              name: "REST Resource Design",
            },
            {
              id: "system-design.api-design.api-patterns",
              name: "API Patterns and Security",
            },
          ],
        },
        {
          name: "Processes and Threads",
          subconcepts: [
            {
              id: "system-design.processes-and-threads.processes-versus-threads",
              name: "Processes versus Threads",
            },
            {
              id: "system-design.processes-and-threads.race-conditions-and-mutual-exclusion",
              name: "Race Conditions and Mutual Exclusion",
            },
          ],
        },
        {
          name: "Relational Data",
          subconcepts: [
            {
              id: "system-design.relational-data.relational-modelling-and-sql",
              name: "Relational Modelling and SQL",
            },
            {
              id: "system-design.relational-data.transactions-and-acid",
              name: "Transactions and ACID",
            },
          ],
        },
      ],
    },
    {
      tier: "platinum",
      patterns: [
        {
          name: "Concurrency",
          subconcepts: [
            {
              id: "system-design.concurrency.concurrency-versus-parallelism",
              name: "Concurrency versus Parallelism",
            },
            {
              id: "system-design.concurrency.synchronisation-primitives",
              name: "Synchronisation and Deadlock",
            },
          ],
        },
        {
          name: "Scaling a Service",
          subconcepts: [
            {
              id: "system-design.scaling-a-service.load-balancing",
              name: "Scaling Out and Load Balancing",
            },
            {
              id: "system-design.scaling-a-service.timeouts-retries-and-circuit-breakers",
              name: "Timeouts, Retries and Circuit Breakers",
            },
          ],
        },
        {
          name: "Communication Styles",
          subconcepts: [
            {
              id: "system-design.communication-styles.protocol-choice",
              name: "Protocol Choice",
            },
          ],
        },
        {
          name: "Storage Fundamentals",
          subconcepts: [
            {
              id: "system-design.storage-fundamentals.database-indexing",
              name: "Database Indexing",
            },
            {
              id: "system-design.storage-fundamentals.data-model-options",
              name: "Data Models and Choosing a Database",
            },
          ],
        },
      ],
    },
    {
      tier: "diamond",
      patterns: [
        {
          name: "Delivery Framework",
          subconcepts: [
            {
              id: "system-design.delivery-framework.requirements-and-estimation",
              name: "Delivery Framework",
            },
          ],
        },
        {
          name: "Core Concepts",
          subconcepts: [
            {
              id: "system-design.core-concepts.caching",
              name: "Caching",
            },
            {
              id: "system-design.core-concepts.replication-and-cap",
              name: "Replication and CAP",
            },
            {
              id: "system-design.core-concepts.sharding",
              name: "Sharding and Consistent Hashing",
            },
          ],
        },
        {
          name: "Building Blocks",
          subconcepts: [
            {
              id: "system-design.building-blocks.blob-storage-and-cdn",
              name: "Blob Storage and CDN",
            },
            {
              id: "system-design.building-blocks.queues-and-streams",
              name: "Queues and Streams",
            },
          ],
        },
        {
          name: "Small Designs",
          subconcepts: [
            {
              id: "system-design.small-designs.small-designs",
              name: "Small Designs",
            },
          ],
        },
      ],
    },
    {
      tier: "master",
      patterns: [
        {
          name: "Scaling Patterns",
          subconcepts: [
            {
              id: "system-design.scaling-patterns.scaling-reads",
              name: "Scaling Reads and Writes",
            },
          ],
        },
        {
          name: "Realtime and Asynchronous Patterns",
          subconcepts: [
            {
              id: "system-design.realtime-and-asynchronous-patterns.real-time-updates",
              name: "Real-time Updates",
            },
            {
              id: "system-design.realtime-and-asynchronous-patterns.managing-long-running-tasks",
              name: "Long-Running and Multi-Step Work",
            },
          ],
        },
        {
          name: "Correctness Patterns",
          subconcepts: [
            {
              id: "system-design.correctness-patterns.dealing-with-contention",
              name: "Dealing with Contention",
            },
          ],
        },
        {
          name: "Data-Shape Patterns",
          subconcepts: [
            {
              id: "system-design.data-shape-patterns.proximity-based-services",
              name: "Proximity-Based Services",
            },
          ],
        },
        {
          name: "Technology Deep Dives",
          subconcepts: [
            {
              id: "system-design.technology-deep-dives.core-databases-in-depth",
              name: "Databases and Search in Depth",
            },
          ],
        },
        {
          name: "Infrastructure Components",
          subconcepts: [
            {
              id: "system-design.infrastructure-components.rate-limiter-and-distributed-cache",
              name: "Redis, Rate Limiters and Caches",
            },
          ],
        },
      ],
    },
    {
      tier: "challenger",
      patterns: [
        {
          name: "Hard Designs Led by One Pattern",
          subconcepts: [
            {
              id: "system-design.hard-designs-led-by-one-pattern.dispatch-and-geo-at-scale",
              name: "Dispatch and Geo at Scale",
            },
            {
              id: "system-design.hard-designs-led-by-one-pattern.crawl-and-pipeline-systems",
              name: "Crawl and Pipeline Systems",
            },
            {
              id: "system-design.hard-designs-led-by-one-pattern.collaborative-and-turn-based-realtime",
              name: "Collaborative and Turn-Based Realtime",
            },
          ],
        },
        {
          name: "Data-Intensive Designs",
          subconcepts: [
            {
              id: "system-design.data-intensive-designs.streaming-aggregation",
              name: "Streaming Aggregation",
            },
            {
              id: "system-design.data-intensive-designs.search-and-ai-serving",
              name: "Search and AI Serving",
            },
            {
              id: "system-design.data-intensive-designs.coordination-and-change-propagation",
              name: "Coordination and Change Propagation",
            },
          ],
        },
        {
          name: "Correctness at Scale and Critique",
          subconcepts: [
            {
              id: "system-design.correctness-at-scale-and-critique.money-and-inventory-correctness",
              name: "Money and Inventory Correctness",
            },
            {
              id: "system-design.correctness-at-scale-and-critique.case-study-critique",
              name: "Case Study Critique",
            },
          ],
        },
      ],
    },
  ],
};
