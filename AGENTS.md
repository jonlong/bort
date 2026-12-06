# Working on bort

## Intent

bort is a personal agent system built to accommodate change. Evolving its behavior, replacing dependencies, and moving infrastructure are expected uses of the architecture, not exceptional disruptions. We are establishing foundations that make this evolution manageable without the system becoming mysterious.

Our discipline is to preserve the system's capacity to change as we build it—not to preserve today's design. An ordinary contribution should tend to maintain that capacity even when its author understands only part of the system. Favor designs that make the natural path a coherent one, rather than relying on the maintainer to correct every contribution.

The principles below are lenses for decisions under ambiguity, not a checklist of approved solutions. When they pull in different directions, explain the tradeoff rather than treating one as an absolute rule.

## Prefer many grey-box modules with small interfaces

Prefer these modules because they facilitate change. A module contains meaningful responsibility behind a small interface, allowing its implementation to evolve without requiring unrelated parts to evolve with it. Its internals remain accessible and understandable when someone needs to investigate or modify them; callers should not need that understanding just to use it.

Contain knowledge, not merely code. An interface that exposes all the assumptions of its implementation spreads the burden of changing those assumptions. Conversely, splitting code into many files is not useful if changing any one of them still requires coordinating changes throughout the others.

The goal is not necessarily fewer concepts in the entire system. It is less knowledge and coordination required to make a change.

## Make the scope of change legible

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

## Ground new work in the existing system

Derive available context before asking the maintainer to reconstruct it. Read the relevant implementation and architecture records in `docs/architecture/`, including their reasons, rejected approaches, and deliberate deferrals. Distinguish recorded intent from your own inference.

The current organizing model separates the domain-agnostic harness from domain-specific capabilities; daemon and durable state from clients and renderers; and durable conversations from replaceable execution environments. Preserve the responsibilities those boundaries protect. If a new need challenges a boundary, make that an explicit decision rather than eroding it incidentally.

Build a small useful slice through the intended structure. Judge it both by what it enables now and by what it does to our ability to evolve the system. A successful change should not only work: it should leave the next change easier to locate, reason about, and carry out.
