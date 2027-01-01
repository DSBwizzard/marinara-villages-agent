import { ErrorNotice } from "../shared/ErrorNotice.js";
import { ConfirmationProvider } from "../shared/confirmation.js";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ExplorationScreen } from "../features/exploration/ExplorationScreen.js";
import { ExplorationNavigation } from "../features/exploration/villages-exploration.js";
import { FoundingScreen } from "../features/founding/FoundingScreen.js";
import { PreparationScreen } from "../features/founding/PreparationScreen.js";
import { PlayerAgenda, type AgendaLocation, type AgendaBookmark } from "../features/residents/PlayerAgenda.js";
import { Mailbox } from "../features/residents/Mailbox.js";
import { ResidentsScreen } from "../features/residents/ResidentsScreen.js";
import { RosterScreen } from "../features/residents/RosterScreen.js";
import { SceneScreen } from "../features/scenes/SceneScreen.js";
import { VenueScreen } from "../features/venues/VenueScreen.js";
import { ELEMENT_TAG } from "../shared/constants.js";
import { DeskWorkspace, DeskLeaveGuard, type DeskDestination, type DeskLeaveCheck } from "../shared/DeskWorkspace.js";
import { RetainedView } from "../shared/RetainedView.js";
import type { DossierNavigation } from "../features/residents/villages-dossier.js";
import type { MenuPage } from "../shared/types.js";
import { menuCategory } from "./navigation.js";
import { MenuScreen } from "./MenuScreen.js";
import type { useVillageController as ControllerFactory } from "./useVillageController.js";
import { useVillageController } from "./useVillageController.js";
import { VillagesFrame } from "./VillagesFrame.js";
import { prepareDeskArtwork } from "../shared/desk-art.js";
import { useMenuDaylight } from "../shared/useVillageLighting.js";
import { MenuAppearanceField } from "../features/settings/SpriteVisualSettings.js";

export function VillagesView({ element }: { element: HTMLElement }) {
  return (
    <ConfirmationProvider>
      <VillagesContent element={element} />
    </ConfirmationProvider>
  );
}

function VillagesContent({ element }: { element: HTMLElement }) {
  const controller = useVillageController({ element });
  const documentRef = useRef<HTMLDivElement>(null);
  const leaveGuard = useRef<DeskLeaveCheck | null>(null);
  const [navigationDisabled, setNavigationDisabled] = useState(false);
  const guardRegistration = useMemo(() => ({ guard: leaveGuard, setDisabled: setNavigationDisabled }), []);
  const moving = useRef(false);
  const lifetime = useRef({ epoch: 0 });
  const outgoing = useRef<Animation | null>(null);
  const incoming = useRef<Animation | null>(null);
  const directArrival = useRef<number | null>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const peopleOrigin = useRef<{ screen: Controller["screen"]; menuPage: MenuPage; focus: HTMLElement | null } | null>(
    null,
  );
  const [mailRecipient, setMailRecipient] = useState("");
  const [phase, setPhase] = useState<"open" | "preparing" | "opening" | "closing">("open");
  const [artworkError, setArtworkError] = useState("");
  const [mapArrival, setMapArrival] = useState<{ id: string; agenda?: AgendaBookmark; mailbox?: boolean } | null>(null);
  const [resumeAgenda, resume] = useState<AgendaBookmark>();
  const arriving = controller.screen === "venue" && mapArrival?.id === controller.venueId;
  const bookVisible =
    controller.screen === "person" || (controller.screen === "menu" && controller.menuPage === "villagers");
  const destination = (screen: Controller["screen"], page = controller.menuPage): DeskDestination | null => {
    if (screen === "person" || (screen === "menu" && page === "villagers")) return "people";
    if (screen === "menu" && page === "repair") return null;
    if (screen === "menu") return "settings";
    if (screen === "venue") return arriving ? null : "places";
    if (screen === "home" && controller.exploreSheet?.tab === "places") return "places";
    return null;
  };
  const active = controller.mailboxOpen ? "mailbox" : destination(controller.screen);
  const inScene = !!controller.room && controller.room.status !== "closed";
  const showingVenue = active === "places" && controller.screen === "venue";
  const fullWidthVenue =
    showingVenue &&
    !controller.mobile &&
    controller.venueReturnTo === "home" &&
    controller.snapshot?.settings.venues.some((place) => place.id === controller.venueId);
  const daylight = useMenuDaylight(controller.snapshot);
  const currentDestination = useRef(active);
  currentDestination.current = active;
  const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  useLayoutEffect(() => {
    const owner = lifetime.current;
    moving.current = false;
    peopleOrigin.current = null;
    returnFocus.current = null;
    setMapArrival(null);
    resume(undefined);
    setMailRecipient("");
    setArtworkError("");
    return () => {
      owner.epoch++;
      outgoing.current?.cancel();
      incoming.current?.cancel();
    };
  }, [controller.snapshot?.worldScope]);
  useLayoutEffect(() => {
    if (controller.screen === "home" || controller.screen === "room") peopleOrigin.current = null;
    if (controller.screen !== "venue") setMapArrival(null);
  }, [controller.screen, controller.exploreSheet?.tab, arriving]);
  useLayoutEffect(() => {
    if (!active || !documentRef.current) {
      moving.current = false;
      setPhase("open");
      return;
    }
    const ticket = lifetime.current.epoch;
    const finishArrival = () => {
      if (ticket !== lifetime.current.epoch) return;
      moving.current = false;
      setPhase("open");
      const focus = element.shadowRoot?.activeElement ?? document.activeElement;
      if (!focus || focus === document.body || !focus.checkVisibility())
        [
          ...(documentRef.current?.querySelectorAll<HTMLElement>(
            "button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled)",
          ) ?? []),
        ]
          .find((node) => node.checkVisibility() && !node.closest("[inert],[hidden]"))
          ?.focus({ preventScroll: true });
    };
    if (directArrival.current === ticket) {
      directArrival.current = null;
      finishArrival();
      return;
    }
    setPhase("opening");
    moving.current = false;
    const animation = documentRef.current.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: reducedMotion() ? 0 : 140,
      easing: "ease-out",
    });
    incoming.current = animation;
    void animation.finished.then(finishArrival).catch(() => {});
    return () => animation.cancel();
  }, [active, element, controller.snapshot?.worldScope]);
  useLayoutEffect(() => {
    if (phase !== "open" || !returnFocus.current) return;
    const origin = returnFocus.current;
    const tab = origin.dataset.exploreTab;
    const focus = origin.isConnected
      ? origin
      : tab
        ? [
            ...(element.shadowRoot ?? element).querySelectorAll<HTMLElement>(`[data-explore-tab="${CSS.escape(tab)}"]`),
          ].find((node) => node.checkVisibility())
        : null;
    if (focus?.checkVisibility() && !focus.closest("[inert]")) {
      returnFocus.current = null;
      focus.focus({ preventScroll: true });
    }
  }, [phase, element]);
  const move = async <T,>(
    next: DeskDestination | null,
    action: () => T | Promise<T>,
    direct = false,
  ): Promise<T | undefined> => {
    if (moving.current) return;
    if (next === active) return action();
    moving.current = true;
    const ticket = ++lifetime.current.epoch;
    setArtworkError("");
    if (next && !direct) {
      setPhase("preparing");
      try {
        await prepareDeskArtwork(daylight);
      } catch {
        if (ticket === lifetime.current.epoch) {
          moving.current = false;
          setPhase("open");
          setArtworkError("Menu artwork could not load. Try again.");
        }
        return;
      }
      if (ticket !== lifetime.current.epoch) return;
    }
    let exit: Animation | null = null;
    if (!direct && active && documentRef.current && !reducedMotion()) {
      setPhase("closing");
      const from = getComputedStyle(documentRef.current).opacity;
      incoming.current?.cancel();
      exit = documentRef.current.animate([{ opacity: from }, { opacity: 0 }], {
        duration: 100,
        easing: "ease-in",
        fill: "forwards",
      });
      outgoing.current = exit;
      await exit.finished.catch(() => {});
    }
    if (ticket !== lifetime.current.epoch) return;
    if (direct) directArrival.current = ticket;
    try {
      return await action();
    } finally {
      exit?.cancel();
      if (outgoing.current === exit) outgoing.current = null;
      requestAnimationFrame(() => {
        if (ticket === lifetime.current.epoch && currentDestination.current === active) {
          moving.current = false;
          setPhase("open");
        }
      });
    }
  };
  const rememberPeopleOrigin = () => {
    if (bookVisible || peopleOrigin.current) return;
    const focus =
      controller.screen === "home" && controller.explorationReturnTab.current === "people"
        ? (controller.explorationOrigin.current ?? element.shadowRoot?.activeElement ?? document.activeElement)
        : (element.shadowRoot?.activeElement ?? document.activeElement);
    peopleOrigin.current = {
      screen: controller.screen,
      menuPage: controller.menuPage,
      focus: focus instanceof HTMLElement ? focus : null,
    };
  };
  const navigation: Controller = {
    ...controller,
    setExploreSheet: (value) => {
      const sheet = typeof value === "function" ? value(controller.exploreSheet) : value;
      if (sheet?.tab === "places" && active !== "places") void move("places", () => controller.setExploreSheet(sheet));
      else controller.setExploreSheet(sheet);
    },
    openMenu: (page) => {
      if (page === "villagers") rememberPeopleOrigin();
      return move(
        destination("menu", page),
        () => {
          controller.setMailboxOpen(false);
          controller.openMenu(page);
        },
        controller.mobile && active === "places" && controller.screen === "home" && page === "villagers",
      );
    },
    openPerson: async (person) => {
      if (moving.current || (leaveGuard.current && !(await leaveGuard.current()))) return false;
      rememberPeopleOrigin();
      return (
        (await move("people", () => {
          controller.setMailboxOpen(false);
          return controller.openPerson(person);
        })) ?? false
      );
    },
    openPlace: (place) => {
      void move("places", () => {
        setMapArrival(null);
        controller.setMailboxOpen(false);
        controller.openPlace(place);
      });
    },
    openVenue: (place) => {
      void move("places", () => {
        setMapArrival(null);
        controller.setMailboxOpen(false);
        controller.openVenue(place);
      });
    },
    returnToScene: () => {
      void move(null, controller.returnToScene);
    },
    closeExploration: () => {
      returnFocus.current = controller.explorationOrigin.current;
      return move(null, controller.closeExploration);
    },
    openRoom: async (place, zone) => {
      await move(null, () => controller.openRoom(place, zone));
    },
    goHome: async () => {
      await move(null, () => {
        controller.setMailboxOpen(false);
        return controller.goHome();
      });
    },
    setScreen: (value) => {
      const screen = typeof value === "function" ? value(controller.screen) : value;
      void move(destination(screen), () => {
        controller.setMailboxOpen(false);
        controller.setScreen(screen);
      });
    },
    setMailboxOpen: (open) => {
      if (open) setMailRecipient(controller.screen === "person" ? (controller.personProfile?.actorId ?? "") : "");
      void move(open ? "mailbox" : destination(controller.screen), () => controller.setMailboxOpen(open));
    },
  };
  const canLeave = async () =>
    !moving.current &&
    (!leaveGuard.current || (await leaveGuard.current())) &&
    (!controller.spriteLeaveGuard.current || (await controller.spriteLeaveGuard.current()));
  // The desk has already checked its document and sprite drafts before moving.
  const showPlayScreen = (screen: "room" | "home") => {
    controller.setSpriteManagerId(null);
    controller.setExploreSheet(null);
    controller.setPickerOpen(false);
    controller.setSettingsError("");
    controller.setOpenPlaceId(null);
    controller.setScreen(screen);
  };
  const goTo = async (target: DeskDestination) => {
    if (target === active && !(target === "places" && controller.screen === "venue")) {
      if (target === "people" && controller.screen === "person") await directory();
      return;
    }
    if (!(await canLeave())) return;
    if (target === "people") navigation.openMenu("villagers");
    else if (target === "settings") navigation.openMenu("index");
    else if (target === "mailbox") {
      setMailRecipient("");
      await move("mailbox", () => controller.setMailboxOpen(true));
    } else {
      await move(
        "places",
        () => {
          controller.setMailboxOpen(false);
          showPlayScreen("home");
          controller.setExploreSheet({ tab: "places" });
        },
        controller.mobile && active === "people" && controller.screen === "menu",
      );
    }
  };
  const exitMenu = async (screen: "room" | "home" = inScene ? "room" : "home", origin?: HTMLButtonElement) => {
    if (!(await canLeave())) return;
    if (origin) returnFocus.current = origin;
    else if (screen === "room" && peopleOrigin.current?.screen === "room")
      returnFocus.current = peopleOrigin.current.focus;
    peopleOrigin.current = null;
    await move(null, () => {
      controller.setMailboxOpen(false);
      showPlayScreen(screen);
    });
  };
  const closePeople = async () => {
    if (!(await canLeave())) return;
    const origin = peopleOrigin.current;
    peopleOrigin.current = null;
    if (!origin || origin.screen === "room") {
      await move(null, () => showPlayScreen("home"));
      return;
    }
    returnFocus.current = origin.focus;
    await move(destination(origin.screen, origin.menuPage), () => {
      controller.setPersonProfile(null);
      controller.setProfileInspection(null);
      controller.setSpriteManagerId(null);
      controller.setMenuPage(origin.menuPage);
      controller.setScreen(origin.screen);
    });
  };
  const directory = async () => {
    if (!(await canLeave())) return false;
    const actor = controller.personProfile?.actorId;
    controller.setSpriteManagerId(null);
    controller.setProfileInspection(null);
    controller.setPersonProfile(null);
    controller.openMenu("villagers");
    requestAnimationFrame(() => {
      const name = (
        controller.snapshot?.villagers.find((person) => person.characterId === actor) ??
        controller.snapshot?.visitors?.find((person) => person.characterId === actor)
      )?.name;
      if (name)
        documentRef.current
          ?.querySelector<HTMLElement>(`[aria-label="${CSS.escape(`Open ${name} profile`)}"]`)
          ?.focus({ preventScroll: true });
    });
    return true;
  };
  const openMapVenue = (place: Parameters<AgendaLocation>[0], agenda?: AgendaBookmark) => {
    setMapArrival({ id: place.id, agenda, mailbox: controller.mailboxOpen });
    controller.explorationReturnTab.current = "map";
    controller.openPlace(place);
    controller.setVenueSection("about");
  };
  const openAgendaPlace: AgendaLocation = async (place, bookmark, close) => {
    const ticket = lifetime.current.epoch;
    if (!(await canLeave()) || ticket !== lifetime.current.epoch) return;
    await move(null, () => {
      close();
      setMailRecipient("");
      controller.setMailboxOpen(false);
      openMapVenue(place, bookmark);
    });
  };
  const backToAgenda =
    arriving && mapArrival?.agenda
      ? () => {
          controller.leaveVenue();
          controller.setMailboxOpen(!!mapArrival.mailbox);
          resume(mapArrival.agenda);
          setMapArrival(null);
        }
      : undefined;
  return (
    <VillagesFrame
      controller={navigation}
      openAgendaPlace={controller.screen === "venue" ? undefined : openAgendaPlace}
    >
      {resumeAgenda && <PlayerAgenda bookmark={resumeAgenda} onClose={() => resume(undefined)} />}
      <DeskLeaveGuard value={guardRegistration}>
        <DeskWorkspace
          active={fullWidthVenue ? null : active}
          daylight={daylight || (active === "settings" && controller.menuPage === "progress")}
          venue={showingVenue}
          phase={phase}
          disabled={navigationDisabled}
          artworkError={artworkError}
          documentRef={documentRef}
          onNavigate={goTo}
          onReturn={exitMenu}
          inScene={inScene}
          phoneNavigation={
            controller.mobile && active === "people" && controller.screen === "menu" ? (
              <ExplorationNavigation
                active="people"
                compact
                disabled={navigationDisabled || phase !== "open"}
                onChoose={(tab, button) => {
                  if (tab === "map") void exitMenu("home", button);
                  else void goTo(tab === "more" ? "settings" : tab);
                }}
              />
            ) : undefined
          }
          onKeyDown={(event) => {
            if (active === "people" && event.key === "Tab") {
              const controls = [
                ...event.currentTarget.querySelectorAll<HTMLElement>(
                  'button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),summary,[tabindex="0"]',
                ),
              ].filter((node) => node.checkVisibility() && !node.closest("[inert],[hidden]"));
              const focus = element.shadowRoot?.activeElement ?? document.activeElement;
              if (event.shiftKey && focus === controls[0]) {
                event.preventDefault();
                controls.at(-1)?.focus();
              } else if (!event.shiftKey && focus === controls.at(-1)) {
                event.preventDefault();
                controls[0]?.focus();
              }
            }
            if (!active || event.key !== "Escape" || event.defaultPrevented) return;
            const dialog = [
              ...(documentRef.current?.querySelectorAll<HTMLElement>('[role="dialog"],dialog[open]') ?? []),
            ].find((node) => node.checkVisibility() && !node.closest("[hidden],[inert]"));
            if (dialog) return;
            const details = [
              ...(documentRef.current?.querySelectorAll<HTMLDetailsElement>("details[open]") ?? []),
            ].find((node) => node.checkVisibility() && !node.closest("[hidden],[inert]"));
            if (details) {
              details.querySelector<HTMLElement>("summary")?.click();
              event.stopPropagation();
              return;
            }
            event.stopPropagation();
            if (fullWidthVenue) {
              void canLeave().then((allowed) => {
                if (allowed) controller.leaveVenue("map");
              });
            } else if (active === "people" && !inScene) void closePeople();
            else void exitMenu();
          }}
        >
          <Mailbox
            open={controller.mailboxOpen}
            snapshot={controller.snapshot}
            portraits={controller.portraits}
            initialResidentId={mailRecipient}
            onClose={() => {
              if (inScene) void exitMenu();
              else navigation.setMailboxOpen(false);
              void controller.loadSnapshot({ quiet: true });
            }}
          />
          <RetainedView active={!controller.mailboxOpen}>
            <VillageScreen
              controller={navigation}
              daylight={daylight}
              onExitMenu={exitMenu}
              openMapVenue={openMapVenue}
              backToAgenda={backToAgenda}
              arriving={arriving}
              people={
                <div hidden={!bookVisible} inert={!bookVisible} className={`${ELEMENT_TAG}-people-session`}>
                  <PeoplePages
                    controller={navigation}
                    active={bookVisible && !controller.mailboxOpen}
                    onDirectory={directory}
                  />
                </div>
              }
            />
          </RetainedView>
        </DeskWorkspace>
      </DeskLeaveGuard>
    </VillagesFrame>
  );
}

type Controller = ReturnType<typeof ControllerFactory>;

type VillageScreenProps = {
  controller: Controller;
  onExitMenu(): void;
  daylight: boolean;
  people: import("react").ReactNode;
  openMapVenue: (place: import("../../shared/contracts/village.js").VillageVenue) => void;
  arriving: boolean;
  backToAgenda?: () => void;
};

function VillageScreen(props: VillageScreenProps) {
  const { controller } = props;
  const { room, sceneRestoration, snapshot, screen, error, loadSnapshot, snapshotFailure } = controller;

  if (!snapshot || (!snapshot.isFounded && screen === "home")) {
    if (!error) return null;
    return (
      <div className={ELEMENT_TAG + "-root"}>
        <section className={ELEMENT_TAG + "-panel"}>
          <ErrorNotice
            action="open"
            message={snapshotFailure?.message === error ? snapshotFailure : error}
            outcome="readFailed"
          />
          <button type="button" className={ELEMENT_TAG + "-button"} onClick={() => void loadSnapshot()}>
            Try again
          </button>
        </section>
      </div>
    );
  }

  if (screen !== "preparing" && snapshot.isFounded && !room && sceneRestoration.status !== "ready") {
    if (sceneRestoration.status !== "error") return null;
    return (
      <div className={ELEMENT_TAG + "-root"}>
        <section className={ELEMENT_TAG + "-panel"} data-scene-restoration-error>
          <ErrorNotice
            action="scene"
            className={ELEMENT_TAG + "-error"}
            message={sceneRestoration.error || "Couldn’t check the Scene."}
            outcome="readFailed"
            style={{ overflowWrap: "anywhere" }}
          />
          <button type="button" className={ELEMENT_TAG + "-button"} onClick={sceneRestoration.retry}>
            Retry Scene check
          </button>
        </section>
      </div>
    );
  }

  return <VillageDestinations {...props} />;
}

function PeoplePages({
  controller,
  active,
  onDirectory,
}: {
  controller: Controller;
  active: boolean;
  onDirectory: () => Promise<boolean>;
}) {
  const [person, setPerson] = useState<DossierNavigation | null>(null);
  if (active && controller.personProfile && controller.personProfile !== person) setPerson(controller.personProfile);
  return (
    <div
      className={`${ELEMENT_TAG}-people-layout`}
      data-profile={controller.screen === "person" && !person?.actorId.startsWith("npc:")}
    >
      <div className={`${ELEMENT_TAG}-people-index`}>
        <RetainedView active={active}>
          <RosterScreen
            key={controller.snapshot?.worldScope}
            controller={{ ...controller, screen: "menu", menuPage: "villagers" }}
            selectedId={controller.screen === "person" ? person?.actorId : undefined}
            onDirectory={onDirectory}
            warmPortraits={
              controller.mobile &&
              (active || (controller.screen === "home" && controller.exploreSheet?.tab === "places"))
            }
          />
        </RetainedView>
      </div>
      {person && !person.actorId.startsWith("npc:") ? (
        <RetainedView key={person.actorId} active={active && controller.screen === "person"}>
          <ResidentsScreen
            controller={{ ...controller, screen: "person", personProfile: person }}
            onDirectory={onDirectory}
          />
        </RetainedView>
      ) : null}
    </div>
  );
}

/** One map, one Venue, and the fixed menu pages; never a history of resident/world data. */
function VillageDestinations({
  controller,
  daylight,
  people,
  openMapVenue,
  arriving,
  onExitMenu,
  backToAgenda,
}: VillageScreenProps) {
  const { screen, menuPage, room, venueId } = controller;
  const [home, setHome] = useState(false);
  const [venue, setVenue] = useState<string | null>(null);
  const [menus, setMenus] = useState<MenuPage[]>([]);
  const page = menuPage === "index" ? "general" : menuPage;
  if (screen === "home" && !home) setHome(true);
  if (screen === "venue" && !arriving && venueId && venue !== venueId) setVenue(venueId);
  if (screen === "menu" && page !== "villagers" && !menus.includes(page)) setMenus([...menus, page]);
  const arrival =
    arriving && venueId ? (
      <VenueScreen
        key={venueId}
        controller={controller}
        backToAgenda={backToAgenda}
        fromMap
        storybookDaylight={daylight}
      />
    ) : undefined;
  return (
    <>
      {home || arrival ? (
        <RetainedView active={screen === "home" || !!arrival}>
          <ExplorationScreen
            controller={controller}
            openMapVenue={openMapVenue}
            daylight={daylight}
            arrival={arrival}
          />
        </RetainedView>
      ) : null}
      {room ? (
        <RetainedView key={room.id} active={screen === "room"}>
          <SceneScreen controller={controller} />
        </RetainedView>
      ) : null}
      {venue ? (
        <RetainedView key={venue} active={screen === "venue" && !arrival}>
          <VenueScreen controller={{ ...controller, screen: "venue", venueId: venue }} storybookDaylight={daylight} />
        </RetainedView>
      ) : null}
      {menus.map((entry) => (
        <RetainedView key={entry} active={screen === "menu" && page === entry}>
          <MenuScreen
            controller={{ ...controller, screen: "menu", menuPage: entry, menuSection: menuCategory(entry) }}
            onExitMenu={onExitMenu}
          />
        </RetainedView>
      ))}
      {people}
      {screen === "preparing" ? (
        <PreparationScreen
          controller={controller}
          onEnter={() => controller.setScreen("home")}
          storybookDaylight={daylight}
        />
      ) : null}
      {screen === "setup" ? (
        <FoundingScreen
          controller={controller}
          storybookDaylight={daylight}
          appearanceControl={
            <>
              <MenuAppearanceField settings={controller.spriteVisualSettings} disabled={controller.busy} compact />
              {controller.spriteVisualSettings.error ? (
                <ErrorNotice action="settings" message={controller.spriteVisualSettings.error} />
              ) : null}
            </>
          }
        />
      ) : null}
    </>
  );
}
