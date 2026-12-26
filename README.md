# Villages

A text-first life sim for [Marinara Engine](https://github.com/Pasta-Devs/Marinara-Engine), built around your Persona and characters from your library. Make a home together, visit your neighbors, build relationships, and help shape the place where you live.

A Village can be a small town, a space station, a workplace, or another shared setting. You describe the place and choose its first residents. Their routines, Wishes, and your conversations give you reasons to come back.

## What you can do

- Create a place with its own map, homes, and community spaces.
- Visit residents and talk or act in ongoing Scenes.
- Learn about people through shared experiences, memories, and relationships.
- Return later to a Village whose clock has kept moving.

New Scenes follow the Village's current time between exchanges. Residents can leave for commitments and others can arrive while you remain in the Venue. Each admitted exchange keeps its captured time, participants, and witnesses; later arrivals do not automatically learn earlier conversations. Returning preserves earlier replies and leaves your draft unsent.

## Status and access

**Villages is an unreleased prototype.** There is no public installer or Villages entry in Engine's official **Download Agents** catalog yet. The maintainer can provide a test build through a separately configured Agent Organizer catalog. Older tagged downloads are historical snapshots, not a supported installer for the current prototype.

For a test installation, the person running your Marinara server needs to install the agreed Villages build on that server. After installation, restart Engine and open **Home → Villages**. The GitHub source-code ZIP is not an installable Villages package.

## Before you start

You need:

- Marinara Engine **2.5.2 or later, before 4.0.0**, with Capability API **1.818** or later for the standard server package. This also supports playing from a phone browser connected to that server. When the phone runs Engine itself, use the separate [on-device build](DEVELOPMENT.md#on-device-package) with Capability API **1.877** or later.
- A configured language-model connection. You must explicitly select connections for both **System** and **GM**; they can use the same connection.
- A Persona and one to three starting characters in your Engine library.
- Map artwork, either uploaded or generated with an image connection. Image generation is optional if you supply your own artwork.

Model requests use your configured providers and may cost money, including during founding and background resident activity. You can turn automatic resident activity off while letting local time advance.

## Your first Village

1. Open **Home → Villages** after your test installation has restarted.
2. In **Setting**, describe the local area, optional standing rules. Select lorebooks for world history and references, and choose **System**, **GM**, and any **Images** connection.
3. Choose your Persona and starting residents in **People**.
4. In **Venues and Map**, open a Venue from the map and use its Zones to set up the starting homes. In Review, check the map and everyone’s sleeping place, then found the Village.
5. Open a Venue from the map, choose **Visit**, and use **Say / Do** to begin interacting.

The [player guide](packages/villages/README.md) walks through setup, Scenes, relationships, artwork, and recovery.

## Saved worlds and test updates

See the [current Village and Scene save formats](docs/architecture-migration.md#saved-work-and-compatibility) before using a test build. Retired formats are rejected without conversion. Use independent fresh storage for an incompatible build; installing a package does not reset a world.

## Development and contributions

See [DEVELOPMENT.md](DEVELOPMENT.md) for building, checks, and test operations, and [architecture and compatibility](docs/architecture-migration.md) for technical contracts. [Upstream contribution guidance](docs/upstream-contribution.md) explains the separate process for a future Marinara-Agents submission.
