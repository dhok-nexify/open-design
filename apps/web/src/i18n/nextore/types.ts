// Dictionary keys that exist only in this downstream fork.
// Upstream locale files must never declare these; they live in ./locales/*.
export interface NextoreDict {
  
  
  /** NexTore edition: a signed-in member without the Designer access right. */
  'accessRequired.title': string;
  
  'accessRequired.body': string;
  
  'nextoreAccount.switchAccount': string;
  
  'nextoreAccount.signOut': string;
  
  'nextoreAccount.signOutFailed': string;

  /** NexTore edition: a rename moved the file's comment thread with it. */
  'nextore.comments.followedRename': string;

  /** NexTore edition: folder-level share section in the artifact dialog. */
  'nextore.project.share.title': string;

  /** NexTore edition: creates the folder ShareObject (distinct from a file link). */
  'nextore.project.share.create': string;

  /** NexTore edition: header entry that opens the stable-release share dialog. */
  'nextore.project.share.action': string;

  /** NexTore edition: the release ZIP is being prepared for sharing. */
  'nextore.project.share.preparing': string;

  /** NexTore edition: the project has no packed release to share yet. */
  'nextore.project.share.noRelease': string;

  /** NexTore edition: preparing the release ZIP for sharing failed. */
  'nextore.project.share.failed': string;

  /** NexTore edition: names the frozen release a link resolves to. */
  'nextore.project.share.releaseSummary': string;

  /** NexTore edition: file row menu entry that shares that exact file. */
  'nextore.artifact.share.rowAction': string;
  'nextorePermissions.title': string;
  'nextorePermissions.description': string;
  'nextorePermissions.inherit': string;
  'nextorePermissions.inheritedFrom': string;
  'nextorePermissions.projectAccess': string;
  'nextorePermissions.groupMember': string;
  'nextorePermissions.manage': string;
  'nextorePermissions.read': string;
  'nextorePermissions.edit': string;
  'nextorePermissions.delete': string;
  'nextorePermissions.download': string;
  'nextorePermissions.lock': string;
  'nextorePermissions.createFile': string;
  'nextorePermissions.createFolder': string;
  'nextorePermissions.add': string;
  'nextorePermissions.remove': string;
  'nextorePermissions.applyToChildren': string;
  'nextorePermissions.inherited': string;
  'nextorePermissions.owner': string;
  'nextorePermissions.noCustom': string;
  'nextorePermissions.noInherited': string;
  'nextorePermissions.loadFailed': string;
  'nextorePermissions.saveFailed': string;
  'nextorePermissions.saved': string;
  'nextorePermissions.managerRequired': string;
  'nextorePermissions.group': string;
  'nextorePermissions.member': string;
  'nextorePermissions.searchGroups': string;
  'nextorePermissions.searchMembers': string;
  'nextorePermissions.noGroups': string;
  'nextorePermissions.noMembers': string;
  'nextorePermissions.selectHint': string;
  'nextorePermissions.addTitle': string;
  'nextorePermissions.confirmAdd': string;
  'nextorePermissions.selected': string;
  'nextorePermissions.expand': string;
  'nextorePermissions.collapse': string;
  'nextorePermissions.retry': string;
  'nextorePermissions.saving': string;
  'nextorePermissions.readOnly': string;
  'nextorePermissions.roleCustom': string;
  'nextorePermissions.roleManagerHint': string;
  'nextorePermissions.roleEditorHint': string;
  'nextorePermissions.roleReaderHint': string;
  'nextorePermissions.roleCustomHint': string;
  'nextorePermissions.customRoleBlocked': string;
  'nextorePermissions.inheritOnHint': string;
  'nextorePermissions.inheritOffHint': string;
  'nextorePermissions.browseHint': string;
  'nextorePermissions.noMemberMatch': string;
  'nextorePermissions.groupIncludesChildren': string;
  'nextorePermissions.truncatedHint': string;
  'nextorePermissions.searchLabel': string;
  'nextorePermissions.searchPlaceholder': string;
  'nextorePermissions.noResults': string;
  'nextorePermissions.selectedCount': string;
  'nextorePermissions.addCount': string;
  'nextorePermissions.noneSelected': string;
  'nextorePermissions.generalAccess': string;
  'nextorePermissions.addPlaceholder': string;
  'nextorePermissions.addAs': string;
  'nextorePermissions.addAction': string;
  'nextorePermissions.alreadyAdded': string;
  'nextorePermissions.noMatchQuery': string;
  'nextorePermissions.noEmail': string;
  'nextorePermissions.newTag': string;
  'nextorePermissions.changedTag': string;
  'nextorePermissions.removedNotice': string;
  'nextorePermissions.undo': string;
  'nextorePermissions.ownerLockHint': string;
  'nextorePermissions.noChanges': string;
  'nextorePermissions.unsavedChanges': string;
  'nextorePermissions.discardConfirm': string;
  'nextorePermissions.discardAction': string;
  'nextorePermissions.keepEditing': string;
  
  'signedOut.title': string;
  
  'signedOut.body': string;
  
  'signedOut.action': string;
  
  
  /** NexTore projects whose files live on another device. */
  'nextoreRemote.title': string;
  
  'nextoreRemote.hint': string;
  
  'nextoreRemote.notOnDevice': string;
  
  'nextoreRemote.notOnDeviceTitle': string;
  
  'nextoreRemote.remoteBadge': string;
  
  'nextoreWorkspace.allProjects': string;
  
  'nextoreWorkspace.currentSpace': string;
  
  'nextoreWorkspace.currentUnknown': string;
  
  'nextoreWorkspace.mine': string;
  
  'nextoreWorkspace.teams': string;
  'projectSpace.personal': string;
  'projectSpace.team': string;
  'projectSpace.shared': string;
  
  'nextoreWorkspace.createHint': string;

  /** NexTore edition: the current workspace's group grant cannot create. */
  'nextoreWorkspace.createForbiddenTitle': string;

  'nextoreWorkspace.createForbidden': string;

  /** NexTore edition: the two exits from the read-only workspace state. */
  'nextoreWorkspace.switchWorkspace': string;

  'nextoreWorkspace.browseProjects': string;
  
  'nextoreWorkspace.switched': string;
  
  'nextoreTeam.roleForGroup': string;
  
  'nextoreTeam.selectedCount': string;
  
  'nextoreShared.title': string;
  
  'nextoreTeam.createAction': string;
  
  'nextoreTeam.dialogTitle': string;
  
  'nextoreTeam.nameLabel': string;
  
  'nextoreTeam.namePlaceholder': string;
  
  'nextoreTeam.groupsLabel': string;
  
  'nextoreTeam.roleManager': string;
  
  'nextoreTeam.roleEditor': string;
  
  'nextoreTeam.roleReader': string;
  
  'nextoreTeam.submit': string;
  
  'nextoreTeam.creating': string;
  
  'nextoreTeam.error': string;

  /** NexTore edition: the creator is not inside any granted group. */
  'nextoreTeam.creatorNotGrantedTitle': string;

  'nextoreTeam.creatorNotGrantedBody': string;

  'nextoreTeam.addMyGroupNamed': string;

  'nextoreTeam.addMyGroupHint': string;
  
  'nextoreTeam.noGroups': string;
  
  'nextoreTeam.searchGroups': string;
  
  'nextoreTeam.truncated': string;
  
  'nextoreTeam.noMatches': string;
  
  'home.noCreateTitle': string;
  
  'home.noCreateBody': string;
  
  'chat.lockedTitle': string;
  
  'chat.lockedBody': string;
  
  'chat.lockedHint': string;
  
  'workspace.projectQuarantined': string;
  
  'nextore.share.subtitle': string;
  
  'nextore.share.expiry': string;
  
  'nextore.share.never': string;
  
  'nextore.share.days': string;
  
  'nextore.share.empty': string;
  
  'nextore.share.loadFailed': string;
  
  'nextore.share.confirmRevoke': string;
  'nextore.artifact.status.loading': string;
  'nextore.artifact.status.notPublished': string;
  'nextore.artifact.status.publishing': string;
  'nextore.artifact.status.published': string;
  'nextore.artifact.status.failed': string;
  'nextore.artifact.status.missing': string;
  'nextore.artifact.status.unavailable': string;
  'nextore.artifact.retry': string;
  'nextore.artifact.retrying': string;
  'nextore.artifact.reason.auth_required': string;
  'nextore.artifact.reason.snapshot_unavailable': string;
  'nextore.artifact.reason.versioning_required': string;
  'nextore.artifact.reason.share_forbidden': string;
  'nextore.artifact.reason.folder_share_forbidden': string;
  'nextore.artifact.reason.nextore_unavailable': string;
  'nextore.artifact.reason.pin_version_unsupported': string;
  'nextore.artifact.share.title': string;
  'nextore.artifact.share.representation': string;
  'nextore.artifact.share.snapshot': string;
  'nextore.artifact.share.source': string;
  'nextore.artifact.share.previewOnly': string;
  'nextore.artifact.share.expiry': string;
  'nextore.artifact.share.never': string;
  'nextore.artifact.share.days': string;
  'nextore.artifact.share.password': string;
  'nextore.artifact.share.create': string;
  'nextore.artifact.share.creating': string;
  'nextore.artifact.share.link': string;
  'nextore.artifact.share.copy': string;
  'nextore.artifact.share.copied': string;
  'nextore.artifact.share.copyFailed': string;
  /**
   * NexTore edition: re-render the snapshot behind an existing link.
   * Optional so a locale that has not been translated yet falls back to the
   * English string instead of failing the dictionary type.
   */
  'nextore.artifact.share.rerender'?: string;
  'nextore.artifact.share.rerendering'?: string;
  'nextore.artifact.share.rerendered'?: string;
  'nextore.artifact.share.revoke': string;
  /** NexTore edition: the only model control a member sees. */
  'nextore.tier.label'?: string;
  'nextore.tier.fast'?: string;
  'nextore.tier.expert'?: string;
  'nextore.tier.hint'?: string;
  'nextore.artifact.share.failed': string;
  'nextore.artifact.share.pinUnavailable': string;
  'nextore.artifact.dialog.title': string;
  'nextore.artifact.download': string;
  'nextore.artifact.downloadUnavailable': string;
  'nextore.artifact.legacy.expired': string;
  'nextore.artifact.legacy.never': string;
  'nextore.artifact.legacy.expiresIn': string;

  /**
   * NexTore edition: the Execution page. The upstream page configures a local
   * CLI or a BYOK provider; this edition only has the platform session, so the
   * copy explains the mode and the runtime while keeping the tier and the
   * model catalog selectable.
   */
  'nextoreExecution.openSettings': string;
  'nextoreExecution.navHint': string;
  'nextoreExecution.pageSubtitle': string;
  'nextoreExecution.scopeProject': string;
  'nextoreExecution.scopeDefault': string;
  'nextoreExecution.modeTitle': string;
  'nextoreExecution.modePlatform': string;
  'nextoreExecution.modePlatformMeta': string;
  'nextoreExecution.modeLocalPolicy': string;
  'nextoreExecution.tierTitle': string;
  'nextoreExecution.tierFastHint': string;
  'nextoreExecution.tierExpertHint': string;
  'nextoreExecution.modelTitle': string;
  'nextoreExecution.modelHint': string;
  'nextoreExecution.modelPresets': string;
  'nextoreExecution.modelCatalog': string;
  'nextoreExecution.runtimeTitle': string;
  'nextoreExecution.runtimeInUse': string;
  'nextoreExecution.runtimeNote': string;
  'nextoreExecution.runtimeEmpty': string;
  'nextoreExecution.runtimeUnavailable': string;
  'nextoreExecution.unavailable': string;
  'nextoreExecution.credentialsNote': string;
  'nextoreExecution.loadFailed': string;

  // Copy added by the execution-page rebuild. These stay optional: the three
  // shipped languages below are translated eagerly and every other overlay
  // falls back to the English value through `t()`, so adding a string never
  // blocks a locale the project does not maintain.
  'nextoreExecution.cardUse'?: string;
  'nextoreExecution.sourceTitle'?: string;
  'nextoreExecution.externalProvider'?: string;
  'nextoreExecution.selectModel'?: string;
  'nextoreExecution.followTier'?: string;
  'nextoreExecution.reselect'?: string;
  'nextoreExecution.resolvedTiers'?: string;
  'nextoreExecution.advancedModels'?: string;
  'nextore.artifact.share.allowDownload'?: string;
  'nextore.artifact.releases.title'?: string;
  'nextore.artifact.releases.download'?: string;
  'nextore.artifact.releases.share'?: string;
  'nextore.artifact.releases.preparing'?: string;
  'nextore.artifact.releases.summary'?: string;
  'nextoreExecution.workspaceDefaultTitle'?: string;
  'nextoreExecution.workspaceDefaultBody'?: string;
  'nextoreExecution.workspaceDefaultNone'?: string;
  'nextoreExecution.workspaceDefaultSave'?: string;
  'nextoreExecution.workspaceDefaultSaved'?: string;
  'nextoreExecution.workspaceDefaultFailed'?: string;
  'nextoreExecution.workspaceDefaultManagerOnly'?: string;
  'nextoreExecution.runtimeInventory'?: string;
  'nextoreExecution.runtimeInventoryMeta'?: string;
  'nextoreExecution.runtimeInventoryHint'?: string;
  'nextoreExecution.runtimeCheckInstalled'?: string;
  'nextoreExecution.runtimeCheckRunning'?: string;
  'nextoreExecution.runtimeExposed'?: string;
  'nextoreExecution.runtimeNotExposed'?: string;
  'nextoreExecution.runtimeInstalled'?: string;
  'nextoreExecution.runtimeInstalledVersion'?: string;
  'nextoreExecution.runtimeNotInstalled'?: string;
  'nextoreExecution.runtimeInstall'?: string;
  'nextoreExecution.runtimeInstallFailed'?: string;
  'nextoreExecution.runtimeInstallUnknown'?: string;
  'nextoreExecution.runtimeNoPinnedPackage'?: string;

  // Source-blocker sentences. Stable daemon codes map to these in
  // nextore/source-reason.ts; untranslated locales fall back to English.
  'nextoreSourceReason.endpointNotConfigured'?: string;
  'nextoreSourceReason.externalProviderNotConfigured'?: string;
  'nextoreSourceReason.agentUnavailable'?: string;
  'nextoreSourceReason.bridgeUnavailable'?: string;
  'nextoreSourceReason.protocolUnsupported'?: string;
  'nextoreSourceReason.agentModelSourceUnsupported'?: string;
  'nextoreSourceReason.catalogUnavailable'?: string;
  'nextoreSourceReason.notOffered'?: string;
  'nextoreSourceReason.sourceNotEnabled'?: string;
  'nextoreSourceReason.vendorLoginRequired'?: string;
  'nextoreSourceReason.notGranted'?: string;
  'nextoreSourceReason.noUsableSource'?: string;
}
