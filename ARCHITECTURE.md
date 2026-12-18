# Architecture

## Design for human understanding and continuous change

Human understanding is the primary architectural constraint. The system must present a small number of coherent concepts, recurring patterns, and clearly named responsibilities that a person can use to build an accurate mental model. Its structure should explain how it works.

Change is a permanent condition of the system. We will continually refactor it, replace dependencies, reimplement components, move responsibilities, and add or remove capabilities. The architecture must preserve the system’s capacity to change without becoming incomprehensible.

## Build gray-box modules with small interfaces

Organize the system as many gray-box modules, each with a coherent responsibility and a small interface. A module may contain substantial behavior, but the rest of the system should only need to understand the contract at its boundary.

Place these boundaries at clean seams in the design. A module should own its assumptions and internal complexity, and it should be testable through the same interface used by its neighbors. Someone should be able to understand, use, replace, or remove it without first understanding the entire system.

“Module” here can mean a function, package, service, repository, or machine. The pattern should repeat at every scale.

## Make the file tree explain the system

Directory structure and file names are part of the architecture. A person should be able to scan the tree and form a useful picture of how the system works, where responsibilities live, and which parts are likely to change together.

Let the structure reflect the responsibilities and boundaries that matter in the system. Names should help a reader predict why something exists, what it owns, and where a change belongs. When a distinction is important to understanding or safely changing the code, make it visible before the file has to be opened.

Use the structure to carry rules as well as meaning. When a path or name implies a boundary, enforce it with imports, types, lint rules, or tests where practical.

## Be deliberate about what we own

Code is cheap to produce. Every implementation we create becomes part of the system’s conceptual surface area. We own its behavior, edge cases, tests, maintenance, migrations, and the decisions embedded in it.

Practice attunement to the system. Notice the capabilities, patterns, and seams already present, and let them inform the solution. Reuse, extension, composition, and new implementation are all available moves. Choose the one that fits the responsibility naturally and preserves the clarity of the whole.

Build our own implementation when it gives the system a meaningfully better fit, boundary, or capability. Make that reason explicit. The ease of generating code is never, by itself, a reason to take ownership of more complexity.
