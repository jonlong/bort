# Working on bort

At the start of work in this repository, read `ARCHITECTURE.md` before forming a plan or changing code. Return to it when deciding responsibilities, boundaries, file structure, or whether to introduce new machinery. Treat it as active design guidance throughout the work.

## Intent

bort is a personal agent system built to accommodate change. Evolving its behavior, replacing dependencies, and moving infrastructure are expected uses of the architecture, not exceptional disruptions. We are establishing foundations that make this evolution manageable without the system becoming mysterious.

Our discipline is to preserve the system's capacity to change as we build it—not to preserve today's design. An ordinary contribution should tend to maintain that capacity even when its author understands only part of the system. Favor designs that make the natural path a coherent one, rather than relying on the maintainer to correct every contribution.

The principles below are lenses for decisions under ambiguity, not a checklist of approved solutions. When they pull in different directions, explain the tradeoff rather than treating one as an absolute rule.

## Independently understandable systems, all the way down

Prefer many grey-box modules with small interfaces because they facilitate change. Each system has a coherent responsibility and an explicit contract with its neighbors. You can understand and work on it without understanding their implementations. When you open it up, the same principle applies to the systems inside it.

This applies at every scale: execution hosts, services, modules, and their constituent parts. bort and bort-worker are separate systems connected by a remote execution contract, not merely two folders in one application. The same reasoning applies within each of them. Start with responsibilities and contracts; let files, repositories, and deployments express those boundaries rather than define them.

Grey-box means the internals remain accessible and understandable when someone needs to investigate or modify them. Small interfaces let those internals evolve without requiring unrelated systems to evolve with them. Independence does not mean no dependencies; it means depending on an understandable contract rather than a neighbor's internal workings.

Contain knowledge, not merely code. An interface that exposes all the assumptions of its implementation spreads the burden of changing those assumptions. Splitting code into more files or services achieves little if understanding or changing one still requires understanding or coordinating all the others.

The goal is not necessarily fewer concepts in the entire system. It is less knowledge and coordination required to make a change.

## Use change as a lens for understanding the architecture

Understand the system by imagining changes to it. Mentally remove a module, replace a dependency, or give a component a different implementation, and follow the consequences. A useful grey-box boundary lets you reason about those consequences through a small interface, without understanding the surrounding system in full. Surprising dependencies reveal where the design is less coherent than it appears.

This is not about making every change cheap or anticipating every future. It is about keeping change understandable. Prefer designs where you can explain what would move, what would remain, and why. These thought experiments inform judgment; they do not imply building dynamic loading or performing disruptive changes. Existing data may still need migration.

The file tree presents our model of the system; simulated change tests whether that model is true.

## Make the structure explain the system

Names and directories should let a reader predict responsibilities and the consequences of change. Prefer the job a piece performs over the library mechanism used to implement it. The structure should describe the whole system consistently, not just organize the files touched by the latest feature.

The structure should make it natural to say: “These are the parts I need to investigate.” A maintainer should have an initial map of a change's impact before tracing the whole codebase.

If Pi Durable releases a radically different 2.0, the places that depend on its model should be identifiable. If bort moves off hwat to a cloud sandbox provider, the places that know about provisioning, Tailscale, and worker connections should be identifiable. Neither change should begin with a hunt for assumptions scattered everywhere.

This does not promise that changes never cross boundaries. It makes the affected responsibilities and possible propagation visible.

## Contain today's assumptions; don't generalize hypothetical futures

Adaptability comes from legible boundaries, not speculative generality. Keep infrastructure- and dependency-specific knowledge in identifiable places without building a universal abstraction for every possible replacement.

Compose existing primitives where they reduce what we must own. Pi Durable supplies substantial agent machinery; our code should express bort's choices rather than casually create competing machinery. But reuse is not an absolute: an adapter or explicit implementation can be better than forcing a primitive to fit and hiding the resulting complexity.

Judge an abstraction by whether it clarifies responsibility and contains change, not whether it looks generic.

## Let the code carry the architecture

Instructions and careful review cannot be the only things holding the system together. Where practical, express established boundaries through interfaces, types, compiler diagnostics, and focused tests. Use judgment to choose the constraint; use deterministic checks to preserve it.

The codebase is also an input to future contributors. Workarounds and obsolete paths become examples that agents copy. Treat removing misleading patterns and improving boundaries as maintenance of future growth, not cosmetic cleanup.

Do not hide necessary complexity. Give it an identifiable home and a reason to exist.

## Document what the system cannot say for itself

Documentation should preserve information that cannot be safely derived from the code, structure, types, configuration, or tests. Let the implementation express what exists and how it works. Use documentation for why it exists, non-obvious policy, external contracts, hazards, and operational knowledge.

Do not duplicate a fact in prose when the system already expresses it clearly.

## Ground new work in the existing system

Derive available context before asking the maintainer to reconstruct it. Read the relevant implementation and architecture records in `docs/architecture/`, including their reasons, rejected approaches, and deliberate deferrals. Distinguish recorded intent from your own inference.

Treat task-specified implementation details as hypotheses, not architectural authority. Before changing code, verify each new path, variable, and external assumption against the documented ownership boundaries. If the requested implementation crosses a boundary, stop and raise the conflict rather than implementing it.

The current organizing model separates the domain-agnostic harness from domain-specific capabilities; daemon and durable state from clients and renderers; and durable conversations from replaceable execution environments. Preserve the responsibilities those boundaries protect. If a new need challenges a boundary, make that an explicit decision rather than eroding it incidentally.

Build a small useful slice through the intended structure. Judge it both by what it enables now and by what it does to our ability to evolve the system. A successful change should not only work: it should leave the next change easier to locate, reason about, and carry out.

## Owner-requested self-update

Only the main coordinator may update the running Bort, and only when the owner explicitly requests it. The coordinator runs the installed `bort update` command locally; this is a narrow exception to delegating risky coding work. Task agents must not deploy the coordinator. Asking to implement, review, or merge update support is not permission to deploy it.

Before starting, tell the owner that chat will disconnect during the restart and they can reattach with `bort chat --no-spawn`. Use the installed command rather than improvising git pulls, builds, host resets, or worker updates. If it reports that installation is required, report that instead of bypassing it.

A started update is not a successful update. Inspect `bort update status`, including after a restart or interrupted command, before claiming success; never blindly repeat an uncertain update. Report failures honestly. Explicitly requested recovery uses `bort update rollback`. If the application CLI is broken, the installed `bort-update status` and `bort-update rollback` commands remain available through host access.
