import { ErrorNotice } from "../../shared/ErrorNotice.js";
import { foundingConnectionUnavailable } from "./suggestion-request.js";
import { FoundingVenueReview } from "./FoundingVenueReview.js";
import { FoundingArrangements } from "./FoundingArrangements.js";
import { createVillagesClientId } from "../../shared/request-id.js";
import { newSetupVenue } from "./FoundingPanels.js";
import { FOUNDING_VENUE_LIMIT, foundingVenueShapeProblem } from "../../../shared/helpers/founding-venues.js";
import { simpleFoundingMap, starterMaps } from "./simple-map.js";
import { selectFoundingHomes } from "./founding-homes.js";
import { useConfirmation } from "../../shared/confirmation.js";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { CardFlipSprite } from "../../shared/CardFlipSprite.js";
import { CONNECTION_SETUP_PROBLEMS, ELEMENT_TAG } from "../../shared/constants.js";
import { useLetterFont } from "../../shared/letter-font-css.js";
import type { MobileMapView } from "../exploration/MapStage.js";
import { defaultView, MapStage } from "../exploration/MapStage.js";
import { AgentConnectionsControls, useAgentConnections } from "../settings/AgentConnections.js";
import { VillageIcon } from "../../shared/VillageIcon.js";
import { Appearance } from "../residents/Appearance.js";
import { FoundingReview } from "./FoundingReview.js";
import { FoundingReviewSetting, type ReviewSettingSection } from "./FoundingReviewSetting.js";
import { FoundingDialog } from "./FoundingDialog.js";
import { FoundingField } from "./FoundingField.js";
import { FoundingGuide, foundingMariSprite } from "./FoundingGuide.js";
import { FoundingHierarchy } from "./FoundingHierarchy.js";
import { FoundingSettingScene, settingBeat } from "./FoundingSettingScene.js";
import {
  FOUNDING_MAP_DETAILS_REQUIRED,
  FOUNDING_MAP_FAILED,
  foundingMapFailure,
  FoundingPersonaSelector,
  FoundingVillagerPicker,
} from "./FoundingPanels.js";
import { FOUNDING_STEP, SETUP_STEPS } from "./founding-steps.js";
import { QuickStartButton } from "./QuickStartButton.js";
import { QuickStartVenues } from "./QuickStartVenues.js";
import { appendFoundingVenue, arrangeQuickStartVenues } from "./quick-start-placement.js";
import { useFoundingKeyboardOverlay } from "./useFoundingKeyboardOverlay.js";
import type { FoundingScreenController } from "./screen-contracts.js";
import { SceneryStyleFields } from "./villages-founding-editor";
import { type FoundingIssue, foundingVenueIssues } from "./villages-founding-workspace-state";
import { playerBackgroundProblem } from "./villages-player-background.js";
const PLACE_ERRORS = {
  name: "Give the village a name.",
  brief: "Tell Mari a little about your Village.",
  locationName: "Name the starting location.",
  setting: "Describe the starting location.",
};
const FOUNDING_ROOT = `${ELEMENT_TAG}-root ${ELEMENT_TAG}-home ${ELEMENT_TAG}-setup-root villages-forging-v2`;
const PHONE_LAYOUT = "(max-width:727px)";
const CHAPTER_MENUS = [undefined, "people", "maps", "venues", "review"] as const;
const VENUE_INTRO = [
  "There’s our Map. Now let’s give your Villagers somewhere to go. A café is a Venue. Its counter and back patio are Zones, where Scenes happen.",
  "Got a place in mind? Choose **Add Venue**. Or choose **Draft All Venues** and I’ll sketch a starting set.",
  "Put your places on the Map, then open **Assignments** to choose who lives and works where. Look at us, doing municipal planning.",
] as const;
type ReviewStage = "people" | "setting" | "map" | "confirm";

function FoundingChapter({
  step,
  explanation,
  mobileScene,
  mapWorkspace,
  mobileTitle,
  mobileHeader,
  mobileReplies,
  onCloseMenu,
  guide,
  bodyRef,
  children,
}: {
  step: number;
  explanation: boolean;
  mobileScene: boolean;
  mapWorkspace: boolean;
  mobileTitle?: string;
  mobileHeader?: ReactNode;
  mobileReplies: ReactNode;
  onCloseMenu(): void;
  guide: ReactNode;
  bodyRef: Ref<HTMLElement>;
  children: ReactNode;
}) {
  const body = (
    <main className="villages-forging-body" data-step={step} ref={bodyRef}>
      {children}
    </main>
  );
  return (
    <div
      className="villages-founding-chapter"
      data-guided={step > 0 || undefined}
      data-explanation={explanation || undefined}
    >
      {guide}
      {explanation ? null : mobileTitle ? (
        mobileScene ? null : (
          <FoundingDialog
            title={mobileTitle}
            headerContent={mobileHeader}
            className={`villages-chapter-menu${mapWorkspace ? " villages-chapter-map" : ""}`}
            headerless={mapWorkspace}
            scrollBody
            onClose={onCloseMenu}
          >
            {body}
            {mobileReplies ? <footer className="villages-founding-menu-actions">{mobileReplies}</footer> : null}
          </FoundingDialog>
        )
      ) : (
        body
      )}
    </div>
  );
}

type FoundingScreenProps = {
  controller: FoundingScreenController;
  storybookDaylight: boolean;
  appearanceControl?: ReactNode;
};
export function FoundingScreen({ controller, storybookDaylight, appearanceControl }: FoundingScreenProps) {
  const {
    busy,
    catalog,
    connectionSetupProblem,
    draftPins,
    draftNeedsReplacement,
    draftSaveError,
    foundVillage,
    generateSetupImage,
    generateSetupTownMap,
    gotoSetupStep,
    movingSetupVenueId,
    nameOfCharacter,
    patchSetupVenue,
    personaDraft,
    personas,
    pickSetupTownMap,
    placeSetupPin,
    portraits,
    retrySetupSaving,
    screen,
    selectedSetupVenueId,
    setConnectionSetupProblem,
    setMovingSetupVenueId,
    setPersonaDraft,
    setSelectedSetupVenueId,
    setSetupFocusIssue,
    setSetupFoundingVillagerIds,
    setSetupMapBusy,
    setSetupMapProblem,
    setSetupMapReviewed,
    setSetupName,
    setSetupLocationName,
    setSetupProblem,
    setSetupPlacementError,
    setSetupSetting,
    setSetupShowIssues,
    setSetupVenues,
    setSetupWorkspace,
    settingsError,
    setupEditorOpen,
    setupFocusIssue,
    setupFoundingVillagerIds,
    setupMapBusy,
    setupMapProblem,
    setupMapPrompt,
    setupMapRequest,
    setupMapShape,
    setupMapSrc,
    setupName,
    setupLocationName,
    setupPlacementError,
    setupPlayerBackground,
    setupProblem: currentSetupProblem,
    setupSetting,
    setSetupContext,
    setupStep,
    setupSuggestionsBusy,
    setupVenueBusy,
    setupVenues,
    setupWorkspace,
    snapshot,
    suggestSetupVenues,
    updateSetupMapRequest,
    uploadSetupImage,
  } = controller;
  const pendingSetting = setupWorkspace.suggestionRequest?.draftSetting && !setupWorkspace.suggestionRequest.failure;
  const suggestionPending = !!setupWorkspace.suggestionRequest && !setupWorkspace.suggestionRequest.failure;
  const addVenuePending = suggestionPending && setupWorkspace.suggestionRequest?.addVenue === true;
  const failedSuggestion = setupWorkspace.suggestionRequest;
  const failedVenueDraft =
    failedSuggestion?.failure &&
    !failedSuggestion.draftSetting &&
    (failedSuggestion.addVenue ||
      !failedSuggestion.venueId ||
      setupVenues.some((venue) => venue.id === failedSuggestion.venueId))
      ? failedSuggestion
      : undefined;
  const rawSetupProblem =
    currentSetupProblem || (setupStep === FOUNDING_STEP.Venues ? failedVenueDraft?.failure : "") || "";
  const venueConnectionUnavailable =
    setupStep === FOUNDING_STEP.Venues &&
    foundingConnectionUnavailable(rawSetupProblem, setupWorkspace.suggestionRequest?.failureCode);
  const setupProblem = venueConnectionUnavailable
    ? "The System connection is unavailable. Choose another model or review it in Engine."
    : rawSetupProblem;
  const connections = useAgentConnections(screen === "setup");
  useEffect(() => {
    if (screen === "setup") setConnectionSetupProblem(connections.setupProblem);
  }, [screen, connections.setupProblem, setConnectionSetupProblem]);
  const [startersOpen, setStartersOpen] = useState(false);
  const [connectionPickerOpen, setConnectionPickerOpen] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [phone, setPhone] = useState(() => window.matchMedia(PHONE_LAYOUT).matches);
  const [reviewStage, setReviewStage] = useState<ReviewStage>("people");
  const [revisiting, setRevisiting] = useState(false);
  const reviewingMap = setupStep === FOUNDING_STEP.Review && reviewStage === "map";
  const reviewScene = setupStep === FOUNDING_STEP.Review && reviewStage === "confirm";
  useEffect(() => {
    const layout = window.matchMedia(PHONE_LAYOUT);
    const update = () => setPhone(layout.matches);
    update();
    layout.addEventListener("change", update);
    return () => layout.removeEventListener("change", update);
  }, []);
  const chapterMenu = CHAPTER_MENUS[setupStep];
  const [venueIntroIndex, setVenueIntroIndex] = useState<number | null>(null);
  const venueIntroPage = venueIntroIndex ?? 0;
  const explainingStarters =
    setupStep === FOUNDING_STEP.Venues &&
    (venueIntroIndex !== null || (phone && setupWorkspace.mobileMenu !== chapterMenu)) &&
    !draftSaveError;
  const confirmStarterHomes = useConfirmation(setupVenues);
  const mobileScene =
    reviewScene ||
    (phone && !!chapterMenu && (explainingStarters || setupWorkspace.mobileMenu !== chapterMenu) && !draftSaveError);
  const beat = settingBeat(setupWorkspace);
  const [settingExpression, setSettingExpression] = useState<Parameters<typeof foundingMariSprite>[0]>("wave");
  const [arrival, setArrival] = useState<"fading" | "turning" | "greeting">();
  const fading = arrival === "fading";
  const turning = arrival === "turning";
  const enteringScene = arrival === "greeting" && setupStep === FOUNDING_STEP.Setting && beat === "welcome";
  const showTitle =
    fading ||
    (setupStep === FOUNDING_STEP.Setting &&
      beat === "welcome" &&
      setupWorkspace.settingBeat === undefined &&
      setupWorkspace.settingIntroPending === true &&
      !draftSaveError);
  const chooseConnections =
    setupStep === FOUNDING_STEP.Setting &&
    setupWorkspace.settingIntroPending === "connections" &&
    !fading &&
    !draftSaveError;
  const prelude = showTitle || chooseConnections || turning;
  const desktopMap =
    !phone &&
    !explainingStarters &&
    (setupStep === FOUNDING_STEP.Maps ||
      setupStep === FOUNDING_STEP.Venues ||
      (setupStep === FOUNDING_STEP.Review && !reviewScene));
  const hierarchyLayer =
    desktopMap || (phone && (setupStep === FOUNDING_STEP.Venues || reviewingMap) && !mobileScene)
      ? undefined
      : explainingStarters
        ? "Venue"
        : setupStep === FOUNDING_STEP.Setting && !prelude && beat !== "welcome"
          ? beat === "village-overview"
            ? "Village"
            : beat === "village"
              ? "Map"
              : "World"
          : setupStep === FOUNDING_STEP.Maps
            ? "Map"
            : setupStep === FOUNDING_STEP.Venues
              ? "Venue"
              : undefined;
  const mariPose =
    prelude && !turning
      ? "looking-up"
      : setupStep === FOUNDING_STEP.Setting
        ? settingExpression
        : explainingStarters || setupStep === FOUNDING_STEP.Maps || (reviewingMap && desktopMap)
          ? "presenting"
          : "neutral";
  const mariFacing = mariPose === "looking-up" ? "right" : "front";
  const mariMirrored = mariPose === "presenting" && desktopMap;
  const mariFlipEnabled = snapshot?.settings.spriteCardFlipEnabled !== false;
  useEffect(() => {
    if (!fading && !turning) return;
    const timer = window.setTimeout(() => setArrival(fading ? undefined : "greeting"), fading ? 350 : 500);
    return () => window.clearTimeout(timer);
  }, [fading, turning]);
  const hasSettingDraft = !!setupWorkspace.settingDraft;
  const settingEditorOpen =
    setupWorkspace.settingEditorOpen ??
    (beat === "village" &&
      hasSettingDraft &&
      !setupWorkspace.suggestionRequest?.draftSetting &&
      !setupWorkspace.settingProblem);
  const setSettingEditorOpen = useCallback(
    (open: boolean) =>
      setSetupWorkspace((workspace) =>
        workspace.settingEditorOpen === open ? workspace : { ...workspace, settingEditorOpen: open },
      ),
    [setSetupWorkspace],
  );
  const [artSettingsOpen, setArtSettingsOpen] = useState(false);
  const confirmMapDefaults = useConfirmation(artSettingsOpen);
  const mapPromptValid = setupMapPrompt.trim().length > 0;
  const closeArtSettings = () => {
    if (mapPromptValid) setArtSettingsOpen(false);
  };
  const [reviewEditor, setReviewEditor] = useState<"map">();
  const [reviewSettingSection, setReviewSettingSection] = useState<ReviewSettingSection>("Map");
  useLetterFont(screen === "setup" ? "lora" : undefined);
  const [openVenueFromMap, setOpenVenueFromMap] = useState<{ id: string }>();
  const [addVenueOpen, setAddVenueOpen] = useState(false);
  const [draftVenuePlan, setDraftVenuePlan] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLElement>(null);
  const mariMoveFrom = useRef<{ element: HTMLElement; bounds: DOMRect }[]>([]);
  const rememberMariPosition = () => {
    if (phone) return;
    mariMoveFrom.current = Array.from(
      rootRef.current?.querySelectorAll<HTMLElement>(".villages-setting-stage") ?? [],
      (element) => ({ element, bounds: element.getBoundingClientRect() }),
    );
  };
  useLayoutEffect(() => {
    const previous = mariMoveFrom.current;
    mariMoveFrom.current = [];
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (phone || !previous.length || motion.matches) return;
    const animations = previous.flatMap(({ element, bounds }) => {
      if (!element.isConnected || !bounds.width || !bounds.height) return [];
      const target = element.getBoundingClientRect();
      if (!target.width || !target.height) return [];
      return element.animate(
        [
          {
            transform: `translate(${bounds.x - target.x}px, ${bounds.y - target.y}px) scale(${bounds.width / target.width}, ${bounds.height / target.height})`,
            transformOrigin: "top left",
          },
          { transform: "none", transformOrigin: "top left" },
        ],
        { duration: 220, easing: "ease" },
      );
    });
    const dialogue = rootRef.current?.querySelector<HTMLElement>(".villages-chapter-guide");
    if (dialogue)
      animations.push(
        dialogue.animate([{ visibility: "hidden" }, { visibility: "visible" }], {
          duration: 0,
          delay: 220,
          fill: "backwards",
        }),
      );
    if (desktopMap && bodyRef.current) {
      animations.push(
        bodyRef.current.animate(
          [
            { opacity: 0, visibility: "hidden" },
            { opacity: 1, visibility: "visible" },
          ],
          { duration: 180, delay: 220, easing: "ease-out", fill: "backwards" },
        ),
      );
    }
    const stop = () => animations.forEach((animation) => animation.cancel());
    motion.addEventListener("change", stop);
    return () => {
      stop();
      motion.removeEventListener("change", stop);
    };
  }, [desktopMap, phone]);
  const connectionGate = useRef<HTMLElement>(null);
  const chapterLine = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (chooseConnections) connectionGate.current?.focus({ preventScroll: true });
  }, [chooseConnections]);
  useEffect(() => {
    rootRef.current?.scrollTo({ top: 0 });
    bodyRef.current?.parentElement?.scrollTo({ top: 0 });
    bodyRef.current?.scrollTo({ top: 0 });
    setValidatedFields((fields) => (fields.includes("map") ? fields.filter((field) => field !== "map") : fields));
  }, [setupStep, screen]);
  useEffect(() => {
    if (screen === "setup" && (mobileScene || explainingStarters)) chapterLine.current?.focus({ preventScroll: true });
  }, [screen, phone, chapterMenu, mobileScene, explainingStarters]);
  useFoundingKeyboardOverlay(rootRef, screen === "setup");
  const mapUpload = useRef<HTMLInputElement>(null);
  const [mapNavigation, setMapNavigation] = useState<MobileMapView | null>(null);
  useEffect(() => {
    setMapNavigation(null);
  }, [setupMapSrc]);
  const [validationAttempt, setValidationAttempt] = useState(0);
  const focusedValidationAttempt = useRef(0);
  const [validatedFields, setValidatedFields] = useState<string[]>([]);
  const clearFieldValidation = (field: string) => setValidatedFields((fields) => fields.filter((key) => key !== field));
  const villageNameError = validatedFields.includes("place-name") && !setupName.trim();
  const villageBrief = setupWorkspace.settingBrief?.trim();
  const villageBriefError = validatedFields.includes("village-brief") && !villageBrief ? PLACE_ERRORS.brief : "";
  const backgroundError = validatedFields.includes("playerBackground")
    ? playerBackgroundProblem(setupPlayerBackground)
    : "";
  const personaError =
    validatedFields.includes("persona") && (!personaDraft || !personas?.some((persona) => persona.id === personaDraft));
  const villagersError =
    validatedFields.includes("villagers") &&
    (setupFoundingVillagerIds.length < 1 ||
      setupFoundingVillagerIds.length > 3 ||
      setupFoundingVillagerIds.some((id) => !catalog?.some((person) => person.id === id)));
  const inlineProblem =
    Object.values(PLACE_ERRORS).includes(setupProblem) ||
    !!backgroundError ||
    setupProblem === "Choose an available Persona." ||
    setupProblem === "Choose one to three available founding villagers." ||
    Object.values(CONNECTION_SETUP_PROBLEMS).includes(setupProblem);
  useEffect(() => {
    if (focusedValidationAttempt.current === validationAttempt) return;
    if (setupStep === FOUNDING_STEP.Setting && beat !== "village-overview" && inlineProblem && !settingEditorOpen) {
      setSettingEditorOpen(true);
      return;
    }
    focusedValidationAttempt.current = validationAttempt;
    if (!setupProblem || !inlineProblem) return;
    const frame = requestAnimationFrame(() => {
      const root = rootRef.current;
      const target = [...(root?.querySelectorAll<HTMLElement>('[aria-invalid="true"], [data-founding-problem]') ?? [])]
        .filter((element) => element.getClientRects().length > 0)
        .sort((a, b) => {
          const first = a.getBoundingClientRect(),
            second = b.getBoundingClientRect();
          return first.top - second.top || first.left - second.left;
        })[0];
      if (!phone) target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "center" });
    });
    return () => cancelAnimationFrame(frame);
  }, [
    setupProblem,
    inlineProblem,
    backgroundError,
    validationAttempt,
    setupStep,
    beat,
    settingEditorOpen,
    setSettingEditorOpen,
    phone,
  ]);
  if (screen === "setup") {
    const connectionPrompt = (
      <AgentConnectionsControls
        connections={connections}
        kind="founding"
        compact
        disabled={!!draftSaveError}
        onContinue={() => {
          if (connections.setupProblem || draftSaveError) return;
          const turn = mariFlipEnabled && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
          setArrival(turn ? "turning" : "greeting");
          setSetupWorkspace((workspace) => ({
            ...workspace,
            settingIntroPending: undefined,
            settingBeat: "welcome",
          }));
        }}
      />
    );
    const title = showTitle ? (
      <div className="villages-founding-title" inert={fading}>
        <div className="villages-founding-logo">
          <h1>Villages</h1>
          <svg className="mari-rgb-static-icon" viewBox="0 15 600 104" aria-hidden="true" focusable="false">
            <path
              fill="currentColor"
              d="M8 102
                    Q30 98 57 96 V85 L73 72 L90 86 V94 H106 V77 L126 60 L146 75 V91
                    H160 V66 L182 48 L203 66 V89 H217 V76 L233 64 H238 V55 H245 V67 L257 78 V88
                    H269 V65 L291 42 L310 62 V87 H328 V59 H340 V38 L350 25 L360 38 V59 H373 V87
                    H392 V81 H400 V69 H426 V76 H447 V92 H458 V84 L473 72 L488 85 V94 H501
                    C502 87 508 83 515 83 C522 83 528 88 529 95 H545 V85 L560 73 L576 86 V98
                    Q587 99 594 103 Q561 98 529 100 C487 101 445 108 399 112
                    C334 118 283 119 230 110 C152 97 81 94 8 102 Z"
            />
          </svg>
        </div>
        <button
          type="button"
          onClick={() => {
            if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) setArrival("fading");
            setSetupWorkspace((workspace) => ({
              ...workspace,
              settingIntroPending: "connections",
            }));
          }}
        >
          START
        </button>
      </div>
    ) : chooseConnections && !phone ? (
      <section
        className="villages-founding-connections"
        aria-label="Choose your models"
        tabIndex={-1}
        ref={connectionGate}
      >
        {connectionPrompt}
      </section>
    ) : turning || chooseConnections ? (
      <span hidden />
    ) : null;
    const openConnectionPicker = () => {
      if (connectionPickerOpen) return;
      connections.refresh();
      setConnectionPickerOpen(true);
    };
    const modelButton = (
      <button
        type="button"
        className="villages-founding-models"
        aria-label={prelude ? "Menu appearance" : "Model Connections"}
        title={prelude ? "Menu appearance" : "Model Connections"}
        aria-haspopup="dialog"
        disabled={
          setupStep === FOUNDING_STEP.Maps &&
          (busy || setupVenueBusy || setupSuggestionsBusy || setupMapBusy || !!setupMapRequest)
        }
        onClick={() => {
          if (prelude) setAppearanceOpen(true);
          else openConnectionPicker();
        }}
      >
        <VillageIcon name="settings" />
      </button>
    );
    const openSettingEditor = () => setSettingEditorOpen(true);
    const changeStep = (step: number, openMenu = false) => {
      rememberMariPosition();
      setSetupFocusIssue(null);
      if (step === FOUNDING_STEP.Review && setupStep !== FOUNDING_STEP.Review) {
        setReviewStage("people");
        setRevisiting(false);
      }
      setVenueIntroIndex(step === FOUNDING_STEP.Venues && setupStep === FOUNDING_STEP.Maps && !openMenu ? 0 : null);
      if (openMenu && step === FOUNDING_STEP.Setting) setSettingEditorOpen(true);
      if (phone && openMenu) {
        setSetupWorkspace((workspace) => ({ ...workspace, mobileMenu: CHAPTER_MENUS[step] }));
      }
      gotoSetupStep(step);
    };
    const wizardVillagers = setupFoundingVillagerIds.map((id) => ({
      id,
      portrait: controller.portraits[id],
      name: catalog?.find((person) => person.id === id)?.name ?? nameOfCharacter(id) ?? "Unavailable character",
    }));
    const nextPin = setupWorkspace.paused ? undefined : setupVenues.find((venue) => venue.id === movingSetupVenueId);
    const selectedPin = setupVenues.find((venue) => venue.id === selectedSetupVenueId) ?? setupVenues[0];
    const setupIssues = foundingVenueIssues(setupVenues, false);
    const openIssue = (issue: FoundingIssue) => {
      setSelectedSetupVenueId(issue.venueId);
      setSetupFocusIssue(issue);
      setSetupWorkspace((state) => ({
        ...state,
        view: issue.field === "placement" ? "map" : "details",
        paused: issue.field !== "placement",
        sections: {
          ...state.sections,
          [issue.venueId]:
            issue.zoneId || issue.field === "description" || issue.field === "layout" ? "zones" : "venue",
        },
        zones: { ...state.zones, [issue.venueId]: issue.zoneId ?? "exterior" },
      }));
      setMovingSetupVenueId(issue.field === "placement" ? issue.venueId : null);
    };
    const mapReady = !setupMapBusy && !addVenuePending;
    const venueDrawer = setupStep === FOUNDING_STEP.Venues;
    const venueShapeProblem = foundingVenueShapeProblem(setupVenues);
    const map = (interactive: boolean) => (
      <div className="villages-forging-map">
        <div className={`${ELEMENT_TAG}-setup-map-viewport`} aria-label="Venue placement map">
          <MapStage
            src={setupMapSrc || simpleFoundingMap()}
            alt={`Map of ${setupLocationName || "your starting location"}`}
            pins={(setupStep === FOUNDING_STEP.Maps ? [] : draftPins).map((pin) => ({
              ...pin,
              selected: false,
              onSelect:
                interactive && !setupVenueBusy && !setupSuggestionsBusy && !addVenuePending
                  ? () => {
                      setSelectedSetupVenueId(pin.id);
                      setSetupFocusIssue(null);
                      setMovingSetupVenueId(null);
                      if (!venueDrawer) {
                        setOpenVenueFromMap({ id: pin.id });
                        setSetupWorkspace((state) => ({ ...state, paused: true, view: "details" }));
                      }
                    }
                  : undefined,
            }))}
            placing={
              !phone &&
              interactive &&
              !!nextPin &&
              mapReady &&
              !setupEditorOpen &&
              !setupSuggestionsBusy &&
              !setupVenueBusy
            }
            view={defaultView("contain")}
            shape={setupMapShape}
            onPlace={!phone && interactive ? (x, y, size) => placeSetupPin(x, y, size, nextPin?.id) : undefined}
            onMovePin={
              interactive && mapReady && !setupEditorOpen && !setupSuggestionsBusy && !setupVenueBusy
                ? (id, x, y, size) => placeSetupPin(x, y, size, id)
                : undefined
            }
            onMoveInvalid={() => setSetupPlacementError("Place the Venue inside the map.")}
            compact={false}
            mobile={false}
            fitToRoom={false}
            exploration
            navigationFit="contain"
            navigationView={mapNavigation}
            onNavigationView={setMapNavigation}
            navigationControlsWhilePlacing
            keyboardPlacementId={!phone && interactive ? (nextPin?.id ?? selectedPin?.id) : undefined}
            onNudgePin={
              interactive && mapReady && !setupSuggestionsBusy && !setupVenueBusy
                ? (id, dx, dy) => {
                    const venue = setupVenues.find((row) => row.id === id);
                    if (!venue) return;
                    placeSetupPin(
                      Math.round(Math.max(0, Math.min(1, (venue.presentation.x ?? 0.5) + dx)) * 10000) / 10000,
                      Math.round(Math.max(0, Math.min(1, (venue.presentation.y ?? 0.5) + dy)) * 10000) / 10000,
                      undefined,
                      id,
                    );
                  }
                : undefined
            }
          />
        </div>
      </div>
    );
    const chooseRoster = (ids: string[]) => {
      if (chapterDisabled || setupMapBusy || setupMapRequest) return;
      clearFieldValidation("villagers");
      const actors = [
        { id: "player", name: "Your" },
        ...ids.map((id) => ({
          id,
          name: catalog?.find((person) => person.id === id)?.name ?? "Villager",
        })),
      ];
      {
        const homes = selectFoundingHomes(
          setupVenues,
          setupWorkspace.unusedHomes ?? [],
          actors,
          setupFoundingVillagerIds.filter((id) => !ids.includes(id)),
        );
        const retained = new Set(homes.venues.map((venue) => venue.id));
        if (selectedSetupVenueId && !retained.has(selectedSetupVenueId)) setSelectedSetupVenueId(null);
        if (movingSetupVenueId && !retained.has(movingSetupVenueId)) setMovingSetupVenueId(null);
        setSetupFocusIssue(null);
        if (openVenueFromMap && !retained.has(openVenueFromMap.id)) setOpenVenueFromMap(undefined);
        setSetupVenues(arrangeQuickStartVenues(homes.venues));
        setSetupWorkspace((workspace) => ({ ...workspace, unusedHomes: homes.unusedHomes }));
      }
      setSetupFoundingVillagerIds(ids);
      setSetupMapReviewed(false);
      setSetupProblem("");
    };
    const chapterDisabled =
      busy || setupEditorOpen || setupSuggestionsBusy || setupVenueBusy || addVenuePending || !!draftSaveError;
    const venueDraftDisabled = chapterDisabled || !!setupMapRequest || !!setupWorkspace.venueReview;
    const addVenueDisabled = venueDraftDisabled || suggestionPending || setupVenues.length >= FOUNDING_VENUE_LIMIT;
    const advanceDisabled =
      chapterDisabled ||
      ((setupStep === FOUNDING_STEP.Maps || setupStep === FOUNDING_STEP.Review) && (setupMapBusy || !!setupMapRequest));
    const validateVillage = () => {
      const problem = !setupName.trim() ? PLACE_ERRORS.name : !villageBrief ? PLACE_ERRORS.brief : "";
      if (!problem) return true;
      setValidatedFields((fields) => [...new Set([...fields, "place-name", "village-brief"])]);
      setValidationAttempt((attempt) => attempt + 1);
      setSetupProblem(problem);
      return false;
    };
    const advanceSetup = () => {
      if (advanceDisabled) return;
      if (connectionSetupProblem) {
        openConnectionPicker();
        return;
      }
      if (setupStep === FOUNDING_STEP.Setting && beat === "village" && !validateVillage()) {
        setSetupWorkspace((workspace) => ({ ...workspace, settingBeat: "village-overview", settingEditorOpen: false }));
        bodyRef.current?.scrollTo({ top: 0 });
        return;
      }
      setValidationAttempt((attempt) => attempt + 1);
      setValidatedFields((fields) => [
        ...new Set([
          ...fields,
          "connections",
          "place-name",
          "location-name",
          "place-setting",
          ...(setupStep === FOUNDING_STEP.Maps ? ["map"] : []),
          ...(setupStep >= FOUNDING_STEP.People
            ? ["persona", "playerBackground", "villagers", ...setupFoundingVillagerIds.map((id) => "backstory:" + id)]
            : []),
        ]),
      ]);
      if (setupStep === FOUNDING_STEP.Maps && !setupMapSrc) {
        requestAnimationFrame(() =>
          bodyRef.current?.querySelector<HTMLElement>(".villages-forging-map-warning")?.focus(),
        );
        return;
      }
      if ((setupStep === FOUNDING_STEP.Venues || reviewingMap) && venueShapeProblem) {
        setSetupProblem(venueShapeProblem);
        if (venueDrawer)
          requestAnimationFrame(() =>
            bodyRef.current?.querySelector(".villages-venue-drawer-problem")?.scrollIntoView({ block: "nearest" }),
          );
        return;
      }
      if ((setupStep === FOUNDING_STEP.Venues || reviewingMap) && setupIssues.length) {
        setSetupShowIssues(true);
        openIssue(setupIssues[0]);
        return;
      }
      if (setupStep === FOUNDING_STEP.Review) {
        rememberMariPosition();
        if (reviewStage === "people") {
          const missingPersona = !personaDraft || !personas?.some((person) => person.id === personaDraft);
          const missingVillagers =
            setupFoundingVillagerIds.length < 1 ||
            setupFoundingVillagerIds.length > 3 ||
            setupFoundingVillagerIds.some((id) => !catalog?.some((person) => person.id === id));
          if (missingPersona || missingVillagers) {
            setSetupProblem(
              missingPersona ? "Choose an available Persona." : "Choose one to three available founding villagers.",
            );
            return;
          }
          setSetupProblem("");
          setReviewStage(revisiting ? (controller.setupMapReviewed ? "confirm" : "map") : "setting");
        } else if (reviewStage === "setting") {
          const problem = !setupName.trim()
            ? PLACE_ERRORS.name
            : !villageBrief
              ? PLACE_ERRORS.brief
              : !setupLocationName.trim()
                ? PLACE_ERRORS.locationName
                : !setupSetting.trim()
                  ? PLACE_ERRORS.setting
                  : "";
          if (problem) {
            setReviewSettingSection(!setupName.trim() || !villageBrief ? "Village" : "Map");
            setValidatedFields((fields) => [...new Set([...fields, "village-brief"])]);
            setSetupProblem(problem);
            return;
          }
          setSetupProblem("");
          setReviewStage(revisiting && controller.setupMapReviewed ? "confirm" : "map");
        } else if (reviewStage === "map") {
          setSetupMapReviewed(true);
          setReviewStage("confirm");
        } else if (!controller.setupMapReviewed) setReviewStage("map");
        else void foundVillage();
      } else changeStep(setupStep + 1);
    };
    const nextReply = (
      <button
        type="button"
        className="villages-forging-primary villages-founding-next-reply"
        data-reader-direction="next"
        disabled={advanceDisabled}
        onClick={advanceSetup}
      >
        {busy
          ? "Saving village…"
          : setupStep === FOUNDING_STEP.Review && reviewStage === "confirm"
            ? "Found village"
            : setupStep === FOUNDING_STEP.Review && revisiting
              ? "Done"
              : "Next"}
      </button>
    );
    const villageNameField = (
      <FoundingField title="Village name" error={villageNameError ? PLACE_ERRORS.name : ""}>
        <input
          autoComplete="off"
          aria-label="Village Name"
          maxLength={snapshot?.settings.villageNameMaxLength ?? 80}
          value={setupName}
          disabled={busy}
          onChange={(event) => {
            setSetupName(event.target.value);
            clearFieldValidation("place-name");
          }}
        />
      </FoundingField>
    );
    const settingFields = (
      <>
        <FoundingField
          title="First map name"
          error={
            validatedFields.includes("location-name") && !setupLocationName.trim() ? PLACE_ERRORS.locationName : ""
          }
        >
          <input
            autoComplete="off"
            placeholder="e.g. The market district"
            maxLength={80}
            value={setupLocationName}
            disabled={busy}
            onChange={(event) => {
              setSetupLocationName(event.target.value);
              clearFieldValidation("location-name");
            }}
          />
        </FoundingField>
        <FoundingField
          title="What’s the first map area like?"
          error={validatedFields.includes("place-setting") && !setupSetting.trim() ? PLACE_ERRORS.setting : ""}
        >
          <textarea
            autoComplete="off"
            aria-label="Location description"
            maxLength={snapshot?.settings.settingMaxLength ?? 4096}
            rows={3}
            value={setupSetting}
            disabled={busy}
            onChange={(event) => {
              setSetupSetting(event.target.value);
              clearFieldValidation("place-setting");
            }}
          />
        </FoundingField>
      </>
    );
    const personaFields = (
      <>
        {" "}
        <h3 aria-label="You">You</h3>
        {personaError ? (
          <p role="alert" data-founding-problem tabIndex={-1}>
            Choose an available Persona.
          </p>
        ) : null}
        <FoundingPersonaSelector
          personas={personas}
          draft={personaDraft}
          onDraft={(id) => {
            setPersonaDraft(id);
            clearFieldValidation("persona");
          }}
          disabled={chapterDisabled || setupMapBusy || !!setupMapRequest}
        />
      </>
    );
    const villagerFields = (
      <>
        {" "}
        <h3 className="villages-initial-residents" aria-label="Initial residents">
          Initial residents
        </h3>
        {villagersError ? (
          <p role="alert" data-founding-problem tabIndex={-1}>
            Choose one to three available founding villagers.
          </p>
        ) : null}
        <FoundingVillagerPicker
          appearance={(id) =>
            setupStep === FOUNDING_STEP.People ? (
              <Appearance
                key={id}
                characterId={id}
                name={wizardVillagers.find((person) => person.id === id)?.name ?? "Resident"}
              />
            ) : null
          }
          catalog={catalog}
          portraits={portraits}
          selectedIds={setupFoundingVillagerIds}
          onChange={chooseRoster}
          disabled={chapterDisabled || setupMapBusy || !!setupMapRequest}
        />
      </>
    );
    const peoplePanel = (
      <div className="villages-people-panel">
        <section className="villages-forging-card">
          {personaFields}
          {villagerFields}
        </section>
      </div>
    );
    const pausedMapRequest = setupMapRequest?.phase === "paused";
    // Older drafts can still contain the original Engine error.
    const mapProblem = setupMapProblem.startsWith("The Engine refused ")
      ? pausedMapRequest
        ? "Couldn’t check map status."
        : foundingMapFailure(setupMapProblem)
      : setupMapProblem;
    const mapNotice =
      (mapPromptValid && mapProblem === FOUNDING_MAP_DETAILS_REQUIRED ? "" : mapProblem) ||
      (validatedFields.includes("map") && !setupMapSrc ? "Choose a starter map, upload an image or generate one." : "");
    const mapArtworkPanel = (
      <section
        className="villages-forging-card villages-quick-map-panel villages-founding-map-artwork"
        aria-label="Map artwork"
      >
        <div className="villages-quick-map-toolbar">
          <h2>{setupLocationName || "Your first Map"}</h2>
          <>
            <button
              type="button"
              aria-haspopup="dialog"
              disabled={busy || setupVenueBusy || setupSuggestionsBusy || setupMapBusy || !!setupMapRequest}
              onClick={() => {
                connections.refresh();
                setArtSettingsOpen(true);
              }}
            >
              Art settings
            </button>
            <button
              type="button"
              disabled={
                busy ||
                setupMapBusy ||
                setupSuggestionsBusy ||
                setupVenueBusy ||
                !setupSetting.trim() ||
                (!setupMapRequest && !mapPromptValid)
              }
              onClick={() => {
                if (setupMapRequest?.phase === "paused") {
                  setSetupMapProblem("");
                  setSetupMapBusy(true);
                  updateSetupMapRequest({ ...setupMapRequest, phase: "waiting" });
                } else void generateSetupTownMap();
              }}
            >
              {setupMapBusy
                ? "Generating map…"
                : setupMapRequest?.phase === "paused"
                  ? "Check map status"
                  : mapProblem.startsWith(FOUNDING_MAP_FAILED)
                    ? "Generate again"
                    : "Generate image"}
            </button>
            <button
              type="button"
              disabled={busy || setupMapBusy || !!setupMapRequest || setupVenueBusy || setupSuggestionsBusy}
              onClick={() => mapUpload.current?.click()}
            >
              Upload image
            </button>
            <input
              ref={mapUpload}
              autoComplete="off"
              hidden
              aria-label="Upload map image"
              type="file"
              accept="image/*"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void pickSetupTownMap(file);
              }}
            />
          </>
        </div>
        {mapNotice ? (
          <ErrorNotice action="founding" message={mapNotice} className="villages-forging-map-warning" tabIndex={-1} />
        ) : null}
        <details
          className="villages-starter-maps"
          open={startersOpen}
          onToggle={(event) => setStartersOpen(event.currentTarget.open)}
        >
          <summary>Free starter maps</summary>
          <div
            style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(min(145px,100%),1fr))", gap: "8px" }}
          >
            {startersOpen &&
              starterMaps.map((title, i) => (
                <button
                  type="button"
                  key={title}
                  disabled={busy || setupMapBusy || !!setupMapRequest || setupVenueBusy || setupSuggestionsBusy}
                  onClick={async () => {
                    const data = atob(simpleFoundingMap(i).split(",")[1]);
                    const bytes = Uint8Array.from(data, (ch) => ch.charCodeAt(0));
                    await pickSetupTownMap(new File([bytes], "map.png", { type: "image/png" }));
                    setStartersOpen(false);
                  }}
                >
                  <img
                    alt=""
                    width="120"
                    style={{ maxWidth: "100%", display: "block", margin: "auto" }}
                    src={simpleFoundingMap(i)}
                  />
                  {title}
                </button>
              ))}
          </div>
        </details>
        {setupMapSrc ? (
          <section className="villages-quick-map" aria-label="Map artwork preview">
            {map(false)}
          </section>
        ) : !mapNotice ? (
          <p>Choose a free starter map, upload artwork or generate an image.</p>
        ) : null}
      </section>
    );
    const venuesPanel = (
      <div className="villages-founding-places">
        {venueDrawer && draftVenuePlan && (
          <FoundingDialog title="Draft All Venues" compact withinChapter onClose={() => setDraftVenuePlan(false)}>
            <label>
              Venue ideas
              <textarea
                autoComplete="off"
                maxLength={4096}
                rows={3}
                value={setupWorkspace.venueBrief ?? ""}
                onChange={(event) => {
                  const venueBrief = event.currentTarget.value;
                  setSetupWorkspace((state) => ({ ...state, venueBrief }));
                }}
              />
            </label>
            <footer>
              <button type="button" onClick={() => setDraftVenuePlan(false)}>
                Back
              </button>
              <button
                type="button"
                className="villages-forging-primary"
                disabled={venueDraftDisabled || suggestionPending}
                onClick={() => {
                  setDraftVenuePlan(false);
                  void suggestSetupVenues({ plan: true });
                }}
              >
                Draft All Venues
              </button>
            </footer>
          </FoundingDialog>
        )}
        {venueDrawer && addVenueOpen && (
          <FoundingDialog title="Add Venue" compact withinChapter onClose={() => setAddVenueOpen(false)}>
            <label>
              Venue ideas (optional)
              <textarea
                autoComplete="off"
                rows={3}
                maxLength={4096}
                value={setupWorkspace.addVenueBrief ?? ""}
                onChange={(event) => {
                  const addVenueBrief = event.currentTarget.value;
                  setSetupWorkspace((state) => ({ ...state, addVenueBrief }));
                }}
              />
            </label>
            <footer>
              <button type="button" onClick={() => setAddVenueOpen(false)}>
                Back
              </button>
              <button
                type="button"
                className="villages-forging-primary"
                disabled={addVenueDisabled}
                onClick={async () => {
                  setAddVenueOpen(false);
                  const id = "venue:" + createVillagesClientId();
                  const ideas = setupWorkspace.addVenueBrief?.trim();
                  if (ideas) {
                    if (!(await suggestSetupVenues({ venueId: id, addVenue: true, venueBrief: ideas }))) return;
                  } else {
                    setSetupVenues((rows) => appendFoundingVenue(rows, newSetupVenue(id, 0.5, 0.5)));
                    setSetupMapReviewed(false);
                    setSetupProblem("");
                    setSetupWorkspace((state) => ({
                      ...state,
                      addVenueBrief: undefined,
                      suggestionRequest:
                        state.suggestionRequest?.addVenue && state.suggestionRequest.failure
                          ? undefined
                          : state.suggestionRequest,
                    }));
                  }
                  setSelectedSetupVenueId(id);
                  setOpenVenueFromMap({ id });
                }}
              >
                Add Venue
              </button>
            </footer>
          </FoundingDialog>
        )}
        {setupWorkspace.venueReview && (
          <FoundingVenueReview
            review={setupWorkspace.venueReview}
            sourceKey={controller.setupBeginningSourceKey}
            current={setupVenues}
            onUse={(venues) => {
              setSetupVenues(venues);
              if (setupWorkspace.venueReview?.replaceAll) {
                setSelectedSetupVenueId(null);
                setMovingSetupVenueId(null);
                setSetupMapReviewed(false);
                setSetupContext((state) => ({
                  ...state,
                  circumstances: state.circumstances.filter((row) => row.scope !== "zone"),
                }));
                setSetupWorkspace((state) => ({
                  ...state,
                  unusedHomes: [],
                  view: "map",
                  paused: false,
                  sections: {},
                  zones: {},
                  inactive: {},
                }));
              }
            }}
            onDismiss={() => {
              setSetupProblem("");
              setSetupWorkspace((state) => ({ ...state, venueReview: undefined }));
            }}
          />
        )}
        <QuickStartVenues
          daylight={storybookDaylight}
          mobile={phone}
          drawer={venueDrawer}
          inlineVenue={desktopMap || phone}
          actionsOnMap={reviewingMap}
          venues={setupVenues}
          locationName={setupLocationName}
          onRetrySaving={() => void retrySetupSaving()}
          onRemove={
            reviewingMap
              ? undefined
              : async (venue) => {
                  if (
                    chapterDisabled ||
                    !(await confirmStarterHomes(
                      `Remove ${venue.name || "this Venue"}, its Zones, assignments and local circumstances?`,
                      { cancel: "Cancel", confirm: "Remove Venue" },
                    ))
                  )
                    return;
                  setSetupVenues((rows) => rows.filter((row) => row.id !== venue.id));
                  setSetupWorkspace((state) => ({ ...state, venueReview: undefined }));
                  setSetupContext((state) => ({
                    ...state,
                    circumstances: state.circumstances.filter(
                      (row) => row.scope !== "zone" || row.venueId !== venue.id,
                    ),
                  }));
                  if (selectedSetupVenueId === venue.id) setSelectedSetupVenueId(null);
                  if (movingSetupVenueId === venue.id) setMovingSetupVenueId(null);
                  setSetupMapReviewed(false);
                  setSetupFocusIssue(null);
                  setSetupProblem("");
                }
          }
          actions={
            <>
              {!reviewingMap && (
                <button type="button" disabled={addVenueDisabled} onClick={() => setAddVenueOpen(true)}>
                  Add Venue
                </button>
              )}
              {phone ? modelButton : null}
              {reviewingMap ? (
                <details
                  className="villages-review-map-options"
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.preventDefault();
                      event.currentTarget.open = false;
                      event.currentTarget.querySelector("summary")?.focus();
                    }
                  }}
                  onClick={(event) => {
                    if (event.target instanceof Element && event.target.closest("button")) {
                      event.currentTarget.open = false;
                      event.currentTarget.querySelector("summary")?.focus();
                    }
                  }}
                >
                  <summary role="button" aria-label="Map options">
                    <span aria-hidden="true">⋯</span>
                  </summary>
                  <div>
                    <button type="button" disabled={chapterDisabled} onClick={() => setReviewEditor("map")}>
                      Map artwork
                    </button>
                  </div>
                </details>
              ) : (
                <QuickStartButton
                  busy={busy || setupSuggestionsBusy}
                  disabled={venueDraftDisabled || !!pendingSetting}
                  pending={suggestionPending && !pendingSetting}
                  onGenerate={() => setDraftVenuePlan(true)}
                />
              )}
            </>
          }
          people={wizardVillagers}
          selectedId={selectedSetupVenueId}
          busy={setupSuggestionsBusy || addVenuePending}
          imageBusy={setupVenueBusy || setupSuggestionsBusy}
          focusIssue={setupFocusIssue}
          saveError={draftSaveError || undefined}
          problem={setupProblem || (setupVenues.length ? venueShapeProblem : "")}
          reportProblem={!!setupProblem && !inlineProblem}
          artworkFailure={controller.setupArtworkFailure}
          problemAction={
            venueConnectionUnavailable ? (
              <button type="button" onClick={openConnectionPicker}>
                Check Model Connections
              </button>
            ) : undefined
          }
          map={
            <>
              {map(true)}
              {setupPlacementError ? <p role="alert">{setupPlacementError}</p> : null}
            </>
          }
          onSelect={(venue) => {
            if (controller.setupArtworkFailure && selectedSetupVenueId !== venue.id) setSetupProblem("");
            setSelectedSetupVenueId(venue.id);
            setSetupFocusIssue(null);
            setMovingSetupVenueId(null);
            setSetupWorkspace((state) => ({ ...state, paused: true, view: "details" }));
          }}
          onReturnToMap={() => {
            if (venueDrawer) setSelectedSetupVenueId(null);
            setSetupFocusIssue(null);
            setSetupWorkspace((state) => ({ ...state, paused: false, view: "map" }));
          }}
          onPatch={(venue) => patchSetupVenue(venue.id, () => venue)}
          openFromMap={openVenueFromMap}
          onMapOpened={() => setOpenVenueFromMap(undefined)}
          onGenerateImage={(venue, area, zoneId) => void generateSetupImage(venue, area, zoneId)}
          onUploadImage={(venue, area, file, zoneId) => void uploadSetupImage(venue, area, file, zoneId)}
        />
      </div>
    );
    const closeChapterMenu = () => setSetupWorkspace((workspace) => ({ ...workspace, mobileMenu: undefined }));
    const backToChapterGuide = () => {
      rememberMariPosition();
      setVenueIntroIndex(setupStep === FOUNDING_STEP.Venues ? VENUE_INTRO.length - 1 : null);
      closeChapterMenu();
    };
    const canCloseChapterMenu = !busy && !setupEditorOpen;
    const reviewBack = () => {
      rememberMariPosition();
      if (reviewStage === "people") {
        if (phone) backToChapterGuide();
        else changeStep(FOUNDING_STEP.Venues, true);
      } else setReviewStage(reviewStage === "setting" ? "people" : reviewStage === "map" ? "setting" : "map");
    };
    const reviewReplies = (
      <>
        {reviewScene && (draftSaveError || setupProblem) ? (
          draftSaveError || !inlineProblem ? (
            <ErrorNotice action={draftSaveError ? "localDraft" : "founding"} message={draftSaveError || setupProblem} />
          ) : (
            <p role="alert">{setupProblem}</p>
          )
        ) : null}
        {reviewScene && draftSaveError ? (
          <button type="button" onClick={() => void retrySetupSaving()}>
            Retry saving draft
          </button>
        ) : null}
        {reviewScene ? (
          <select
            aria-label="Review details"
            value=""
            disabled={chapterDisabled}
            onChange={(event) => {
              const section = event.target.value;
              if (section !== "people" && section !== "setting" && section !== "map") return;
              rememberMariPosition();
              setRevisiting(true);
              setSetupWorkspace((workspace) => ({ ...workspace, mobileMenu: chapterMenu }));
              setSetupProblem("");
              setReviewStage(section);
            }}
          >
            <option value="" disabled>
              Review details
            </option>
            <option value="people">People ({wizardVillagers.length})</option>
            <option value="setting">Setting</option>
            <option value="map">Map ({setupVenues.length} Venues)</option>
          </select>
        ) : (
          !revisiting && (
            <button type="button" data-reader-direction="back" disabled={chapterDisabled} onClick={reviewBack}>
              Back
            </button>
          )
        )}
        {nextReply}
      </>
    );
    const guide =
      setupStep > FOUNDING_STEP.Setting ? (
        <FoundingGuide
          scene
          inactive={phone && !mobileScene}
          paginate={!explainingStarters}
          lineRef={chapterLine}
          replies={
            reviewScene ? (
              reviewReplies
            ) : setupStep === FOUNDING_STEP.Review && !phone ? null : (
              <>
                <button
                  type="button"
                  data-reader-direction="back"
                  disabled={busy || setupEditorOpen}
                  onClick={() => {
                    if (explainingStarters && venueIntroPage > 0) setVenueIntroIndex(venueIntroPage - 1);
                    else if (setupStep === FOUNDING_STEP.Venues && !explainingStarters) backToChapterGuide();
                    else changeStep(setupStep - 1, true);
                  }}
                >
                  Back
                </button>
                {phone || explainingStarters ? (
                  <button
                    type="button"
                    className="villages-forging-primary"
                    data-reader-direction="next"
                    disabled={chapterDisabled}
                    onClick={() => {
                      if (explainingStarters && venueIntroPage < VENUE_INTRO.length - 1) {
                        setVenueIntroIndex(venueIntroPage + 1);
                        return;
                      }
                      rememberMariPosition();
                      setVenueIntroIndex(null);
                      if (phone) setSetupWorkspace((workspace) => ({ ...workspace, mobileMenu: chapterMenu }));
                    }}
                  >
                    Next
                  </button>
                ) : (
                  nextReply
                )}
              </>
            )
          }
        >
          {explainingStarters
            ? VENUE_INTRO[venueIntroPage]!
            : setupStep === FOUNDING_STEP.Review
              ? reviewScene
                ? "Ready to found " +
                  setupName +
                  "? " +
                  wizardVillagers.length +
                  (wizardVillagers.length === 1 ? " villager" : " villagers") +
                  ", " +
                  setupVenues.length +
                  (setupVenues.length === 1 ? " Venue." : " Venues.")
                : reviewingMap
                  ? "Check your Map and everyone's home."
                  : "One last look at your people, setting, and Map."
              : [
                  "",
                  "Choose who you’ll play and who lives here. I recommend making sure your Villagers have Sprites assigned to their Character Card, otherwise they’ll spend every Scene doing their best impression of a passport photo.",
                  desktopMap
                    ? "Let’s give our first Map a face. Upload an image you have, or generate one here."
                    : "Let’s give our first Map a face. Upload an image you have, or generate one here. Then we can put the places on it.",
                  "Here are your starting Venues. You can give them names and place them on the Map.",
                ][setupStep]!}
        </FoundingGuide>
      ) : null;
    const setupNotice =
      setupProblem &&
      !reviewScene &&
      (!inlineProblem || setupStep === FOUNDING_STEP.Review) &&
      !venueConnectionUnavailable &&
      setupStep !== FOUNDING_STEP.Venues ? (
        inlineProblem ? (
          <p className={`${ELEMENT_TAG}-error`} role="alert">
            {setupProblem}
          </p>
        ) : (
          <ErrorNotice action="founding" message={setupProblem} className={`${ELEMENT_TAG}-error`} />
        )
      ) : null;
    const draftSaveNotice =
      draftSaveError && !reviewScene ? (
        <div className="villages-forging-notice">
          <ErrorNotice action="localDraft" message={draftSaveError} />
          <button type="button" onClick={() => void retrySetupSaving()}>
            {draftNeedsReplacement ? "Replace unreadable draft" : "Retry saving draft"}
          </button>
        </div>
      ) : null;
    const notices = (
      <>
        {setupNotice}
        {draftSaveNotice}
        {settingsError ? <ErrorNotice action="settings" message={settingsError} /> : null}
      </>
    );
    return (
      <div
        data-mobile={phone ? "true" : "false"}
        className={FOUNDING_ROOT}
        data-step={setupStep}
        data-desktop-map={desktopMap || undefined}
        data-review={setupStep === FOUNDING_STEP.Review || undefined}
        data-review-stage={setupStep === FOUNDING_STEP.Review ? reviewStage : undefined}
        data-review-scene={reviewScene || undefined}
        data-founding-submitting={(reviewScene && busy) || undefined}
        data-lighting={storybookDaylight ? "day" : "night"}
        data-scene-arrival={enteringScene || undefined}
        data-title={showTitle || undefined}
        data-prelude={prelude || undefined}
        data-title-fading={fading || undefined}
        data-mari-turning={turning || undefined}
        aria-busy={fading || turning || undefined}
        ref={rootRef}
      >
        <div className="villages-setting-stage" aria-hidden="true">
          <CardFlipSprite
            url={foundingMariSprite(mariPose)}
            facing={mariFacing}
            mirrored={mariMirrored}
            view={mariFacing === "front" ? "front" : "side"}
            framing="full"
            enabled={mariFlipEnabled}
            animate
            stepKey={mariPose}
            transformOrigin="var(--shoe-center, 50%) bottom"
          />
        </div>
        {hierarchyLayer ? <FoundingHierarchy current={hierarchyLayer} /> : null}
        <ol className="villages-forging-steps" aria-label="Founding phases" role="list">
          {SETUP_STEPS.map((label, index) => (
            <li
              key={label}
              aria-label={label}
              aria-current={index === setupStep ? "step" : undefined}
              data-complete={index < setupStep || undefined}
              title={label}
            >
              <span aria-hidden="true" className="villages-founding-star">
                {index <= setupStep ? "✦" : "✧"}
              </span>
              {index === setupStep ? (
                <span className="villages-founding-step-label" aria-hidden="true">
                  {label}
                </span>
              ) : null}
            </li>
          ))}
        </ol>
        {(
          prelude
            ? !phone || !chooseConnections
            : !phone || (!(setupStep === FOUNDING_STEP.Setting && settingEditorOpen) && (!chapterMenu || mobileScene))
        )
          ? modelButton
          : null}
        {connectionPickerOpen ? (
          <FoundingDialog title="Model Connections" onClose={() => setConnectionPickerOpen(false)}>
            <div className="villages-founding-editor-body">
              {appearanceControl}
              <AgentConnectionsControls connections={connections} kind="founding" compact />
            </div>
            <footer>
              <button type="button" disabled={connections.saving} onClick={() => setConnectionPickerOpen(false)}>
                Back
              </button>
            </footer>
          </FoundingDialog>
        ) : null}
        {setupStep === FOUNDING_STEP.Maps && artSettingsOpen ? (
          <FoundingDialog title="Art settings" onClose={closeArtSettings}>
            <div className="villages-founding-editor-body">
              <AgentConnectionsControls connections={connections} kind="images" compact />
              {appearanceControl}
              <SceneryStyleFields
                value={controller.sceneryStyle}
                profileId={controller.sceneryStyleProfileId}
                onChange={controller.setSceneryStyle}
                onProfileChange={controller.setSceneryStyleProfileId}
              />
              <label>
                Map details
                <textarea
                  autoComplete="off"
                  aria-label="Map details"
                  required
                  aria-invalid={!mapPromptValid || undefined}
                  aria-describedby={!mapPromptValid ? "villages-map-prompt-error" : undefined}
                  maxLength={1500}
                  rows={8}
                  value={setupMapPrompt}
                  onChange={(event) => controller.setSetupMapPrompt(event.target.value)}
                />
              </label>
              {!mapPromptValid ? (
                <p id="villages-map-prompt-error" role="alert">
                  Enter Map details.
                </p>
              ) : null}
              <label>
                Exclude from map
                <textarea
                  autoComplete="off"
                  aria-label="Exclude from map"
                  maxLength={1500}
                  rows={2}
                  value={controller.setupMapNegativePrompt}
                  onChange={(event) => controller.setSetupMapNegativePrompt(event.target.value)}
                />
              </label>
            </div>
            <footer>
              <button
                type="button"
                disabled={connections.saving}
                onClick={async () => {
                  if (
                    await confirmMapDefaults("Replace Map details and Exclude from map with their defaults?", {
                      cancel: "Keep editing",
                      confirm: "Restore defaults",
                    })
                  ) {
                    controller.setSetupMapPrompt(snapshot.settings.townMapLayoutPrompt);
                    controller.setSetupMapNegativePrompt(snapshot.settings.townMapNegativePrompt);
                  }
                }}
              >
                Restore defaults
              </button>
              <button type="button" disabled={connections.saving || !mapPromptValid} onClick={closeArtSettings}>
                Back
              </button>
            </footer>
          </FoundingDialog>
        ) : null}
        {phone && chooseConnections ? (
          <FoundingDialog
            title="Choose your models"
            className="villages-founding-connections villages-founding-connections-dialog"
            headerContent={
              <>
                <h3>Choose your models</h3>
                {modelButton}
              </>
            }
            onClose={() => setSetupWorkspace((workspace) => ({ ...workspace, settingIntroPending: true }))}
          >
            {connectionPrompt}
          </FoundingDialog>
        ) : null}
        {appearanceOpen ? (
          <FoundingDialog
            title="Menu appearance"
            className="villages-founding-appearance"
            onClose={() => setAppearanceOpen(false)}
          >
            {appearanceControl}
            <footer>
              <button type="button" onClick={() => setAppearanceOpen(false)}>
                Back
              </button>
            </footer>
          </FoundingDialog>
        ) : null}
        {setupStep === FOUNDING_STEP.Review && reviewEditor ? (
          <FoundingDialog
            title="Review map"
            className="villages-review-editor villages-review-editor-map"
            onClose={() => setReviewEditor(undefined)}
          >
            {mapArtworkPanel}
            <footer>
              <button type="button" disabled={busy} onClick={() => setReviewEditor(undefined)}>
                Back
              </button>
              <button
                type="button"
                className="villages-forging-primary"
                disabled={
                  chapterDisabled ||
                  setupMapBusy ||
                  !!setupMapRequest ||
                  !setupMapSrc ||
                  setupIssues.some((issue) => issue.field === "placement")
                }
                onClick={() => {
                  setSetupMapReviewed(true);
                  setReviewEditor(undefined);
                }}
              >
                Done
              </button>
            </footer>
          </FoundingDialog>
        ) : null}
        <FoundingChapter
          step={setupStep}
          explanation={explainingStarters || reviewScene}
          mapWorkspace={setupStep === FOUNDING_STEP.Venues || reviewingMap}
          bodyRef={bodyRef}
          guide={guide}
          mobileScene={mobileScene}
          mobileTitle={phone && chapterMenu ? SETUP_STEPS[setupStep] : undefined}
          mobileHeader={
            <>
              <h3>
                {setupStep === FOUNDING_STEP.Review
                  ? reviewStage === "people"
                    ? "People"
                    : reviewStage === "setting"
                      ? "Setting"
                      : "Review " + setupName
                  : SETUP_STEPS[setupStep]}
              </h3>
              {modelButton}
            </>
          }
          mobileReplies={
            reviewingMap ? (
              reviewReplies
            ) : setupStep === FOUNDING_STEP.Review ? null : (
              <>
                <button type="button" disabled={!canCloseChapterMenu} onClick={backToChapterGuide}>
                  Back
                </button>
                {nextReply}
              </>
            )
          }
          onCloseMenu={backToChapterGuide}
        >
          {setupStep === FOUNDING_STEP.People ? peoplePanel : null}
          <div hidden={setupStep !== FOUNDING_STEP.Setting} className="villages-place-panels">
            {setupStep === FOUNDING_STEP.Setting ? (
              <FoundingSettingScene
                controller={controller}
                connectionProblem={connections.setupProblem}
                phone={phone}
                editorOpen={settingEditorOpen && !prelude}
                enteringScene={enteringScene}
                title={title}
                notices={notices}
                villageNameField={villageNameField}
                villageInvalid={villageNameError || !!villageBriefError}
                villageBriefError={villageBriefError}
                mapFields={settingFields}
                mapEditorHeader={
                  <>
                    <h3>Your first Map</h3>
                    {modelButton}
                  </>
                }
                onValidateVillage={validateVillage}
                onEditSetting={openSettingEditor}
                onBeatChange={() => {
                  setArrival(undefined);
                  bodyRef.current?.scrollTo({ top: 0 });
                }}
                onExpressionChange={setSettingExpression}
                next={nextReply}
              />
            ) : null}
          </div>
          {setupStep === FOUNDING_STEP.Maps ? mapArtworkPanel : null}
          {setupStep === FOUNDING_STEP.Venues || reviewingMap ? venuesPanel : null}
          {reviewingMap && !phone ? <footer className="villages-review-actions">{reviewReplies}</footer> : null}
          {setupStep === FOUNDING_STEP.Review && (reviewStage === "people" || reviewStage === "setting") ? (
            <FoundingReview section={reviewStage} actions={reviewReplies}>
              {reviewStage === "people" ? (
                <>
                  {peoplePanel}
                  <FoundingArrangements venues={setupVenues} people={wizardVillagers} />
                </>
              ) : (
                <FoundingReviewSetting
                  controller={controller}
                  villageName={villageNameField}
                  mapFields={settingFields}
                  disabled={chapterDisabled}
                  section={reviewSettingSection}
                  onSection={setReviewSettingSection}
                  villageBriefError={villageBriefError}
                />
              )}
            </FoundingReview>
          ) : null}
          {setupStep !== FOUNDING_STEP.Setting ? notices : null}
        </FoundingChapter>
      </div>
    );
  }
  return null;
}
