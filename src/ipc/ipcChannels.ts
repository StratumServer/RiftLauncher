export const IPC_CHANNELS = {
  UTILS: {
    GET_APP_VERSION: "get-app-version",
    GET_OS: "get-os",
    LOG_MESSAGE: "log-message",
    SET_PREVENT_APP_CLOSE: "set-prevent-app-close",
    OPEN_ON_BROWSER: "open-on-browser",
    COPY_TO_CLIPBOARD: "copy-to-clipboard",
    SELECT_FOLDER_DIALOG: "select-folder-dialog",
    PREVENTED_APP_CLOSE: "prevented-app-close"
  },
  APP_UPDATER: {
    UPDATE_AVAILABLE: "update-available",
    DOWNLOAD_UPDATE: "download-update",
    UPDATE_DOWNLOAD_PROGRESS: "update-download-progress",
    UPDATE_ERROR: "update-error",
    UPDATE_DOWNLOADED: "update-downloaded",
    UPDATE_AND_RESTART: "update-and-restart"
  },
  CONFIG_MANAGER: {
    GET_CONFIG: "get-config",
    SAVE_CONFIG: "save-config",
    // Pulled once by the renderer on mount rather than pushed, so a notice getConfig produced
    // before anything was listening (see configManager.ts's pendingConfigRecoveryNotice) is never
    // lost.
    GET_CONFIG_RECOVERY_NOTICE: "get-config-recovery-notice"
  },
  MODS_MANAGER: {
    GET_INSTALLED_MODS: "get-installed-mods",
    GET_SERVER_MODS: "get-server-mods",
    SET_MOD_ENABLED: "set-mod-enabled",
    REPLACE_MODDB_PAGE: "replace-moddb-page",
    CACHE_MOD_IMAGE: "cache-mod-image",
    EXPORT_MODPACK: "export-modpack",
    IMPORT_MODPACK: "import-modpack",
    CLEAR_MOD_ICON_MEMORY_CACHE: "clear-mod-icon-memory-cache",
    GET_MOD_PROFILES: "get-mod-profiles",
    SAVE_MOD_PROFILES: "save-mod-profiles",
    GET_MOD_CONFIGS: "get-mod-configs",
    APPLY_MOD_CONFIGS: "apply-mod-configs"
  },
  PATHS_MANAGER: {
    GET_CURRENT_USER_DATA_PATH: "get-current-user-data-path",
    DELETE_PATH: "delete-path",
    MOVE_PATH: "move-path",
    FORMAT_PATH: "format-path",
    REMOVE_FILE_FROM_PATH: "remove-file-from-path",
    CHECK_PATH_EMPTY: "check-empty-path",
    CHECK_PATH_EXISTS: "check-path-exists",
    ENSURE_PATH_EXISTS: "ensure-path-exists",
    OPEN_PATH_ON_FILE_EXPLORER: "open-path-on-file-explorer",
    DOWNLOAD_ON_PATH: "download-on-path",
    EXTRACT_ON_PATH: "extract-on-path",
    RUN_INSTALLER: "run-installer",
    COMPRESS_ON_PATH: "compress-on-path",
    DOWNLOAD_PROGRESS: "download-progress",
    EXTRACT_PROGRESS: "extract-progress",
    COMPRESS_PROGRESS: "compress-progress",
    CHANGE_PERMS: "change-perms",
    COPY_TO_ICONS: "copy-to-icons"
  },
  GAME_MANAGER: {
    EXECUTE_GAME: "execute-game",
    LOOK_FOR_A_GAME_VERSION: "look-for-a-game-version",
    GET_PLAY_SESSIONS: "get-play-sessions",
    FORGET_PLAY_SESSIONS: "forget-play-sessions",
    GET_GAME_LOG_REPORT: "get-game-log-report"
  },
  OPTIMUM_MANAGER: {
    GET_MANIFEST: "optimum-get-manifest",
    APPLY_OVERLAY: "optimum-apply-overlay",
    RESTORE_VANILLA: "optimum-restore-vanilla",
    PATCH_PROGRESS: "optimum-patch-progress"
  },
  NET_MANAGER: {
    QUERY_URL: "query-url",
    COUNT_MODDB_DOWNLOAD: "count-moddb-download",
    FETCH_RELEASE_NOTES: "fetch-release-notes"
  },
  BACKGROUNDS_MANAGER: {
    ENSURE_BACKGROUND: "ensure-background",
    COPY_CUSTOM_BACKGROUND: "copy-custom-background"
  },
  ACCOUNT_MANAGER: {
    LOGIN: "account-login",
    REMOVE_ACCOUNT: "account-remove"
  },
  INSTALLATION_ACTIVITY: {
    ACQUIRE_LEASE: "installation-activity-acquire-lease",
    RELEASE_LEASE: "installation-activity-release-lease"
  },
  WORLDS_MANAGER: {
    LIST: "worlds-list",
    BACKUP: "worlds-backup",
    RESTORE: "worlds-restore",
    DELETE: "worlds-delete",
    DELETE_BACKUP: "worlds-delete-backup",
    TRANSFER: "worlds-transfer"
  }
}
