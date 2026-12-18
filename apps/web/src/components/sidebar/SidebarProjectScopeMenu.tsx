import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox";
import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import type {
  EnvironmentId,
  EnvironmentMachineKind,
  ResolvedKeybindingsConfig,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { CheckIcon, FolderIcon, FolderPlusIcon, SettingsIcon } from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useReducer,
  useRef,
  useState,
} from "react";

import { useOrderWhileOpen } from "~/hooks/useOrderWhileOpen";
import { useProjectPin } from "~/hooks/useProjectGroupUpdate";
import { shortcutLabelForCommand } from "~/keybindings";
import type { SidebarProjectSnapshot } from "~/sidebarProjectGrouping";
import { textDirection } from "~/textDirection";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { ProjectRowActions } from "../ProjectComboboxRow";
import { ProjectEnvironmentBadge } from "../ProjectEnvironmentBadge";
import { ProjectFavicon } from "../ProjectFavicon";
import { isProjectPinShortcut, ProjectPinButton } from "../ProjectPinButton";
import {
  ADD_PROJECT_SCOPE_ITEM_VALUE,
  projectGroupHasEnvironment,
  reduceSidebarProjectScopeMenuState,
} from "../Sidebar.logic";
import { useVirtualizedCombobox, VirtualizedComboboxList } from "../VirtualizedComboboxList";
import { Button } from "../ui/button";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../ui/combobox";
import { TooltipScrollDismissArea } from "../ui/tooltip";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";

const ALL_PROJECTS_SCOPE_VALUE = "all";
const ALL_ENVIRONMENTS_SCOPE_VALUE = "all-environments";

function projectScopeItemKey(projectKey: string) {
  return `project:${projectKey}`;
}

function environmentScopeItemKey(environmentId: EnvironmentId) {
  return `environment:${environmentId}`;
}

const EMPTY_PROJECT_GROUP_MAP: ReadonlyMap<string, SidebarProjectSnapshot> = new Map();
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

function identityKey(value: string) {
  return value;
}

function ProjectScopeRowIcon(props: {
  readonly isSelected: boolean;
  readonly children: ReactNode;
}) {
  return (
    <span className="relative flex shrink-0">
      {props.children}
      {props.isSelected ? (
        <span className="pointer-events-none absolute -right-1 -bottom-1 grid size-3 place-items-center rounded-full bg-primary ring-2 ring-popover">
          <CheckIcon className="size-2 text-primary-foreground" strokeWidth={4} aria-hidden />
        </span>
      ) : null}
    </span>
  );
}

export interface SidebarProjectScopeMenuProps {
  readonly scopeGroups: readonly SidebarProjectSnapshot[];
  readonly scopedProjectGroups: readonly SidebarProjectSnapshot[];
  readonly projectScopeKeys: readonly string[];
  readonly environmentScopeId: EnvironmentId | null;
  readonly environmentLabelById: ReadonlyMap<EnvironmentId, string>;
  readonly showProjectEnvironments: boolean;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly environmentMachineById: ReadonlyMap<EnvironmentId, EnvironmentMachineKind>;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly onSetProjectScopeKeys: (keys: readonly string[]) => void;
  readonly onSetEnvironmentScopeId: (id: EnvironmentId | null) => void;
  readonly onToggleProjectScopeKey: (key: string) => void;
  readonly onOpenProjectSettings: (projectGroup: SidebarProjectSnapshot) => void;
  readonly onOpenAddProject: () => void;
}

/**
 * Isolated sidebar scope dropdown. Keeps transient open/search state and virtualized
 * list work out of `Sidebar` so opening or filtering never re-renders thread rows.
 */
export function SidebarProjectScopeMenu({
  scopeGroups,
  scopedProjectGroups,
  projectScopeKeys,
  environmentScopeId,
  environmentLabelById,
  showProjectEnvironments,
  primaryEnvironmentId,
  environmentMachineById,
  keybindings,
  onSetProjectScopeKeys,
  onSetEnvironmentScopeId,
  onToggleProjectScopeKey,
  onOpenProjectSettings,
  onOpenAddProject,
}: SidebarProjectScopeMenuProps) {
  const gt = useGT();
  const [menuState, dispatchMenu] = useReducer(reduceSidebarProjectScopeMenuState, {
    open: false,
    query: "",
  });
  const [popupMounted, setPopupMounted] = useState(false);
  const hasPopupContent = menuState.open || popupMounted;
  const baseFilter = ComboboxPrimitive.useFilter();
  const { canPinProjectGroup, toggleProjectGroupPin } = useProjectPin();
  const combobox = useVirtualizedCombobox();
  // Safari may click after Ctrl+click opens settings; suppress that selection until the picker reopens.
  const suppressNextScopeChangeRef = useRef(false);

  const showEnvironmentScopes = environmentLabelById.size > 1;
  const environmentIds = [...environmentLabelById.keys()];
  const environmentKeys = showEnvironmentScopes
    ? [ALL_ENVIRONMENTS_SCOPE_VALUE, ...environmentIds.map(environmentScopeItemKey)]
    : [];
  const environmentIdByKey =
    hasPopupContent && showEnvironmentScopes
      ? new Map(environmentIds.map((id) => [environmentScopeItemKey(id), id] as const))
      : null;
  const availableProjects =
    environmentScopeId === null
      ? scopeGroups
      : scopeGroups.filter((project) => projectGroupHasEnvironment(project, environmentScopeId));

  // Base UI tracks selection by key while closed, without needing the row lookup map.
  const projectKeys = [
    ADD_PROJECT_SCOPE_ITEM_VALUE,
    ALL_PROJECTS_SCOPE_VALUE,
    ...availableProjects.map((project) => projectScopeItemKey(project.projectKey)),
  ];
  const projectGroupByScopeKey: ReadonlyMap<string, SidebarProjectSnapshot> = hasPopupContent
    ? new Map(
        availableProjects.map(
          (project) => [projectScopeItemKey(project.projectKey), project] as const,
        ),
      )
    : EMPTY_PROJECT_GROUP_MAP;

  // Pinning from a row keeps rows in place while the menu is open.
  const orderedProjectKeys = useOrderWhileOpen(projectKeys, identityKey, hasPopupContent);
  const orderedKeys = [...environmentKeys, ...orderedProjectKeys];

  const projectScopeKeySet: ReadonlySet<string> = hasPopupContent
    ? new Set(projectScopeKeys)
    : EMPTY_STRING_SET;
  const firstProjectKey =
    projectScopeKeys[0] === undefined ? null : projectScopeItemKey(projectScopeKeys[0]);
  const selectedKey =
    projectScopeKeys.length > 1
      ? null
      : firstProjectKey !== null && orderedProjectKeys.includes(firstProjectKey)
        ? firstProjectKey
        : environmentScopeId !== null
          ? environmentScopeItemKey(environmentScopeId)
          : ALL_PROJECTS_SCOPE_VALUE;

  const initialScrollKey =
    firstProjectKey ??
    (environmentScopeId === null ? null : environmentScopeItemKey(environmentScopeId));
  const initialSelectedIndex =
    hasPopupContent && initialScrollKey !== null ? orderedKeys.indexOf(initialScrollKey) : -1;

  const normalizedQuery = hasPopupContent ? menuState.query.trim().normalize("NFC") : "";
  const matchesQuery = (label: string) =>
    baseFilter.contains(label.normalize("NFC"), normalizedQuery);
  const filteredEnvironmentKeys =
    normalizedQuery.length === 0
      ? environmentKeys
      : environmentKeys.filter((key) => {
          const id = environmentIdByKey?.get(key);
          const label = id === undefined ? undefined : environmentLabelById.get(id);
          return label !== undefined && matchesQuery(label);
        });
  const filteredProjectKeys =
    normalizedQuery.length === 0
      ? orderedProjectKeys
      : orderedProjectKeys.filter((key) => {
          const project = projectGroupByScopeKey.get(key);
          return project !== undefined && matchesQuery(project.displayName);
        });
  const filteredKeys =
    normalizedQuery.length === 0
      ? orderedKeys
      : [...filteredEnvironmentKeys, ...filteredProjectKeys];

  const labelForKey = (key: string) => {
    if (key === ADD_PROJECT_SCOPE_ITEM_VALUE) return gt`Add project`;
    if (key === ALL_PROJECTS_SCOPE_VALUE) return gt`All projects`;
    if (key === ALL_ENVIRONMENTS_SCOPE_VALUE) return gt`All environments`;
    const environmentId = environmentIdByKey?.get(key);
    return environmentId === undefined
      ? (projectGroupByScopeKey.get(key)?.displayName ?? key)
      : (environmentLabelById.get(environmentId) ?? key);
  };

  const scopedProjectNames = scopedProjectGroups.map((project) => project.displayName).join(", ");
  const scopedEnvironmentLabel =
    environmentScopeId === null ? undefined : environmentLabelById.get(environmentScopeId);
  const triggerLabel = !showEnvironmentScopes
    ? scopedProjectNames
      ? gt`Projects: ${{ projects: scopedProjectNames }}`
      : gt`Projects`
    : scopedProjectNames && scopedEnvironmentLabel
      ? gt`Filter threads: ${{ projects: scopedProjectNames }} on ${{ environment: scopedEnvironmentLabel }}`
      : scopedProjectNames
        ? gt`Filter threads by project: ${{ projects: scopedProjectNames }}`
        : scopedEnvironmentLabel
          ? gt`Filter threads by environment: ${{ environment: scopedEnvironmentLabel }}`
          : gt`Filter threads`;

  const pinShortcutLabel = hasPopupContent
    ? shortcutLabelForCommand(keybindings, "thread.pin")
    : null;

  const handleProjectSettings = (
    event: ReactMouseEvent<HTMLElement> | ReactKeyboardEvent<HTMLInputElement>,
    projectGroup: SidebarProjectSnapshot,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    suppressNextScopeChangeRef.current = true;
    combobox.clearHighlight();
    dispatchMenu({ type: "project-settings-opened" });
    onOpenProjectSettings(projectGroup);
  };

  const commitKeySelection = (key: string) => {
    if (key === ADD_PROJECT_SCOPE_ITEM_VALUE) {
      dispatchMenu({ type: "open-changed", open: false });
      onOpenAddProject();
      return;
    }
    if (key === ALL_ENVIRONMENTS_SCOPE_VALUE) {
      onSetEnvironmentScopeId(null);
      return;
    }
    const environmentId = environmentIdByKey?.get(key);
    if (environmentId !== undefined) {
      onSetEnvironmentScopeId(environmentId);
      return;
    }
    if (key === ALL_PROJECTS_SCOPE_VALUE) {
      onSetProjectScopeKeys([]);
      return;
    }
    const project = projectGroupByScopeKey.get(key);
    if (project) onSetProjectScopeKeys([project.projectKey]);
  };

  const listExtraData = {
    projectScopeKeys,
    environmentScopeId,
    environmentLabelById,
    showProjectEnvironments,
    primaryEnvironmentId,
    environmentMachineById,
    pinShortcutLabel,
    scopeGroups,
  };

  return (
    <Combobox
      items={orderedKeys}
      filteredItems={filteredKeys}
      autoHighlight
      virtualized
      itemToStringLabel={labelForKey}
      open={menuState.open}
      onOpenChange={(open, eventDetails) => {
        if (eventDetails.isCanceled) return;
        if (open) {
          suppressNextScopeChangeRef.current = false;
          setPopupMounted(true);
        }
        if (!open) combobox.clearHighlight();
        dispatchMenu({ type: "open-changed", open });
      }}
      onOpenChangeComplete={(open) => {
        if (!open) setPopupMounted(false);
      }}
      onItemHighlighted={(key, eventDetails) => {
        combobox.onItemHighlighted(menuState.open, key, eventDetails);
      }}
      value={selectedKey}
      onValueChange={(key, eventDetails) => {
        if (suppressNextScopeChangeRef.current) {
          suppressNextScopeChangeRef.current = false;
          return;
        }
        if (!key) return;
        const project = projectGroupByScopeKey.get(key);
        if (project && eventDetails.event instanceof MouseEvent && eventDetails.event.shiftKey) {
          // Canceling skips Base UI's commit, which would freeze the search query, and its close.
          eventDetails.cancel();
          onToggleProjectScopeKey(project.projectKey);
          return;
        }
        commitKeySelection(key);
      }}
    >
      <ComboboxTrigger render={<SidebarHeaderIconButton label={triggerLabel} />}>
        {scopedProjectGroups.length > 1 ? (
          <span className="flex shrink-0">
            {scopedProjectGroups.slice(0, 2).map((project, index) => (
              <span
                key={project.projectKey}
                className={
                  index === 0 ? "flex" : "-ml-1 flex rounded-[25%] bg-sidebar ring-2 ring-sidebar"
                }
              >
                <ProjectFavicon
                  project={project}
                  fallbackProjects={groupIconFallbacks(project.memberProjects, project)}
                  className="size-3.5"
                />
              </span>
            ))}
          </span>
        ) : scopedProjectGroups[0] ? (
          <span className="flex shrink-0">
            <ProjectFavicon
              project={scopedProjectGroups[0]}
              fallbackProjects={groupIconFallbacks(
                scopedProjectGroups[0].memberProjects,
                scopedProjectGroups[0],
              )}
              className="size-4"
            />
          </span>
        ) : environmentScopeId !== null ? (
          <EnvironmentMachineIcon
            aria-hidden
            kind={environmentMachineById.get(environmentScopeId) ?? "server"}
            className="size-4"
          />
        ) : (
          <FolderIcon className="size-4" />
        )}
      </ComboboxTrigger>
      {/* Refocusing the trigger after a pointer close shows its focus ring and opens its tooltip. */}
      <ComboboxPopup
        aria-label={gt`Projects`}
        align="start"
        collisionAvoidance={{ side: "flip", align: "shift" }}
        className="w-[min(18rem,var(--available-width))] overflow-hidden"
        finalFocus={(closeType) => closeType === "keyboard"}
        render={<TooltipScrollDismissArea holdPositionOnExit />}
      >
        <ComboboxSearchInput
          aria-label={
            showEnvironmentScopes ? gt`Search environments and projects` : gt`Search projects`
          }
          placeholder={
            showEnvironmentScopes ? gt`Search environments and projects...` : gt`Search projects...`
          }
          value={menuState.query}
          onKeyDown={(event) => {
            if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) {
              return;
            }
            const scopeKey = combobox.getHighlightedKey();
            const project = scopeKey ? projectGroupByScopeKey.get(scopeKey) : null;
            // The thread pin shortcut pins the highlighted project here.
            if (
              project &&
              canPinProjectGroup(project) &&
              isProjectPinShortcut(event, keybindings)
            ) {
              event.preventDefault();
              event.stopPropagation();
              toggleProjectGroupPin(project);
              return;
            }
            if (event.ctrlKey || event.altKey || event.metaKey) return;
            if (event.shiftKey && event.key === "Enter") {
              if (!project) return;
              event.preventDefault();
              onToggleProjectScopeKey(project.projectKey);
              return;
            }
            if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) {
              return;
            }
            if (project) handleProjectSettings(event, project);
          }}
          onChange={(event) => {
            dispatchMenu({
              type: "query-changed",
              query: event.target.value,
            });
          }}
        />
        <ComboboxEmpty>
          {showEnvironmentScopes ? (
            gt`No matching environments or projects.`
          ) : (
            <T>No matching projects.</T>
          )}
        </ComboboxEmpty>
        <VirtualizedComboboxList
          items={filteredKeys}
          controller={combobox}
          extraData={listExtraData}
          initialSelectedIndex={initialSelectedIndex}
          searchQuery={menuState.query}
          aria-multiselectable
          aria-label={gt`Projects`}
          renderItem={(key, index) => {
            const label = labelForKey(key);
            const isAddProject = key === ADD_PROJECT_SCOPE_ITEM_VALUE;
            const project = projectGroupByScopeKey.get(key);
            const environmentId = environmentIdByKey?.get(key) ?? null;
            const isEnvironment = environmentId !== null || key === ALL_ENVIRONMENTS_SCOPE_VALUE;
            const isSelected = isEnvironment
              ? environmentId === environmentScopeId
              : project
                ? projectScopeKeySet.has(project.projectKey)
                : projectScopeKeys.length === 0;
            const sectionLabel = !showEnvironmentScopes
              ? null
              : key === filteredEnvironmentKeys[0]
                ? gt`Environments`
                : key === filteredProjectKeys[0]
                  ? gt`Projects`
                  : null;
            const option = (
              <ComboboxItem
                key={key}
                index={index}
                aria-posinset={index + 1}
                aria-setsize={filteredKeys.length}
                hideIndicator
                value={key}
                aria-selected={isAddProject ? undefined : isSelected}
                // The icon badge marks selection; Base UI's single value would shade one row.
                data-selected={undefined}
                onContextMenu={(event) => {
                  if (project) handleProjectSettings(event, project);
                }}
              >
                {isAddProject ? (
                  <FolderPlusIcon className="size-4 shrink-0" />
                ) : (
                  <ProjectScopeRowIcon isSelected={isSelected}>
                    {project ? (
                      <ProjectFavicon
                        project={project}
                        fallbackProjects={groupIconFallbacks(project.memberProjects, project)}
                        className="size-4 shrink-0"
                        defer
                      />
                    ) : isEnvironment ? (
                      <EnvironmentMachineIcon
                        aria-hidden
                        kind={
                          environmentId === null
                            ? "server"
                            : (environmentMachineById.get(environmentId) ?? "server")
                        }
                        className="size-4 shrink-0"
                      />
                    ) : (
                      <FolderIcon className="size-4 shrink-0" />
                    )}
                  </ProjectScopeRowIcon>
                )}
                <span
                  className="min-w-0 truncate text-sm"
                  dir={project ? textDirection(label) : undefined}
                >
                  {label}
                </span>
                {project && showProjectEnvironments ? (
                  <ProjectEnvironmentBadge
                    group={project}
                    primaryEnvironmentId={primaryEnvironmentId}
                    machineByEnvironmentId={environmentMachineById}
                  />
                ) : null}
                {project ? (
                  <ProjectRowActions
                    pin={
                      canPinProjectGroup(project) ? (
                        <ProjectPinButton
                          name={project.displayName}
                          pinned={project.pinned}
                          shortcutLabel={pinShortcutLabel}
                          onToggle={() => toggleProjectGroupPin(project)}
                        />
                      ) : null
                    }
                    settings={
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        tabIndex={-1}
                        aria-hidden="true"
                        title={gt`Project settings for ${{ project: project.displayName }}`}
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                          handleProjectSettings(event, project);
                        }}
                      >
                        <SettingsIcon className="size-3.5" />
                      </Button>
                    }
                  />
                ) : (
                  <span className="ml-auto size-7 shrink-0 sm:size-6" />
                )}
              </ComboboxItem>
            );
            return sectionLabel === null ? (
              option
            ) : (
              <div role="presentation">
                <div aria-hidden className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
                  {sectionLabel}
                </div>
                {option}
              </div>
            );
          }}
        />
      </ComboboxPopup>
    </Combobox>
  );
}
