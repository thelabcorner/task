# Devices and Device Manager

## Product model

Devices is a local management workspace, not a second monitoring engine. Storage, Network and Graphics reuse existing providers. Wi-Fi is conditional on native WLAN or IP Helper evidence; Bluetooth reports availability explicitly. Device Manager is a separate on-demand PnP inventory, with device-class and connection-tree views.

## Native authority and lifecycle

- SetupAPI enumerates present and installed device instances independently, collecting class, friendly name, manufacturer, service, hardware IDs, location, parent and driver package metadata.
- Configuration Manager supplies live status and problem codes. Unknown status stays unknown; absent devices are not presented as running.
- Inventory and PnP operations serialize through the native PnP gate and run on blocking workers, outside the telemetry sampler.
- State transitions open the exact instance with SetupDiOpenDeviceInfoW rather than enumerating all devices, and revalidate live presence, problem code and DN_DISABLEABLE as applicable. Windows remains the privilege authority. Explicit Disable device uses CM_DISABLE_PERSIST; the system root is excluded. No automatic elevation or forced restart.
- Properties invokes the documented Windows DeviceProperties_RunDLL dialog for the exact instance. Update driver uses DiShowUpdateDevice; rollback uses DiRollbackDriver; uninstall uses DiUninstallDevice without a request to delete the driver package. Rollback and uninstall revalidate the observed driver INF and version. Windows cancellation, access denial and restart requirements are surfaced.
- A 20-second in-process inventory cache retains one snapshot; explicit refresh bypasses it. Icons have a separate process-lifetime cache (4,096 device and 512 class entries, least-recently-used eviction). Device icons key on instance identity, class GUID and driver INF/version; class icons key on class GUID. Successful icons never expire. Failed lookups retry after five minutes. Neither status changes, temporary removal, ordinary refresh nor snapshot invalidation flushes icons. Successful direct driver update or rollback invalidates only the affected device's icon entries. The native gate is held by the blocking worker even if the requesting WebView abandons its await.
- Storage rename uses a local drive root, volume GUID, serial number and expected previous label; execution validates all four again before calling the volume API.
- Wireless enumeration uses WLAN interface GUIDs and saved profiles, with no password retrieval. Connect/disconnect are requests, not proof of connection state. Classic Bluetooth inventory is local and does not initiate background discovery.
- Bluetooth Manager separates passive inventory from explicit scanning. Classic inquiry runs on a blocking worker for one bounded inquiry (5.12 seconds on the primary enumerated radio), and WinRT BLE advertisements are collected for five seconds, with bounded unique addresses and advertised metadata. The Bluetooth gate serializes scan and management operations. Scan results are observations, not a live proximity guarantee. No background discovery or high-frequency polling.
- Classic pairing uses Windows authentication UI; BLE uses Windows device pairing. Unpairing targets exact known endpoints, and radio power requests use Windows permission checks. A confirmed power-off affects every enumerated Bluetooth radio. No generic connect/disconnect is fabricated for profile-managed devices.
- BLE paired endpoints use Windows AssociationEndpoint properties for reported address and connection state. Public-address observations can augment a unique current endpoint; random addresses and ambiguous matches remain separate. Unknown state is never treated as disconnected or unpaired. Advertisement RSSI and TX power are measured/reported, never estimated.
- Management operations accept a closed action enum. Fixed system executables include ipconfig /flushdns and rundll32 with the absolute system devmgr.dll path and validated exact device ID for properties; no shell or caller-selected commands.
- Existing physical-disk, device and GPU collectors remain authoritative. No new fast background sampler.

## Presentation

- Shared Task ScrollView, desktop context menu renderer and compact selectors.
- Devices overview uses 40px rows; Device Manager uses 26px virtualized rows and a docked inspector.
- Search includes class, name, manufacturer, service, driver and hardware IDs. Connection traversal handles missing parents, case-insensitive IDs, cycles and deep graphs without recursive calls.
- Hidden devices, unknown status, problems and unavailable providers are distinguished.
- Categories are keyed by the Windows setup class GUID and labeled with its localized class description. The default type view starts collapsed and honors NoDisplayClass and DN_NO_SHOW_IN_DM; Show hidden devices reveals those entries alongside non-present instances.
- SetupDiLoadClassIcon and SetupDiLoadDeviceIcon supply local Windows icons. The shared owned-HICON rasterizer encodes transparent PNGs, releases native resources, and deduplicates payloads into a bounded snapshot icon table. Missing device icons fall back to class icons and then Task glyphs; hidden devices are dimmed and status overlays are separate.
- Interactive device disable, uninstall and Bluetooth forget show the exact selected target and consequences before applying. Properties is available from the context menu, double-click and Alt+Enter. Native class-specific property pages remain Windows-owned.
- Retain the last inventory in frontend memory across tab switches, and weakly cache searchable text by immutable device record. Manual refresh and mutation reconciliation bypass snapshot freshness; failed mutations also reconcile. No periodic high-rate enumeration.

## Release gates

1. TypeScript, production bundle, native Rust check and deterministic tree/serialization tests.
2. Read-only live Windows inventory; verify duplicate IDs, capabilities, absent nodes and exact driver metadata.
3. Visual verification in desktop WebView: dense light/dark layouts, virtual scroll, filters, keyboard interaction and context menus.
4. Opt-in live mutation matrix on disposable/nonessential devices and volumes. Verify Windows access-denied behavior, refresh/reconciliation and recovery. Do not disable an active display, primary network adapter, storage controller or input device during automated tests.
5. Package and restart verification, including wireless capability discovery on systems without a WLAN adapter.

## Explicit remaining parity

Standalone Task-native replacements for every Windows property page, optional driver-store package deletion, event-driven hotplug refresh, resource allocation and event-log views inside Task, Bluetooth profile-specific connection controls, GATT service/characteristic exploration and battery telemetry, nearby Wi-Fi network discovery/new-profile creation, per-adapter IP management, disk repair/optimization and GPU vendor tuning remain separate work. The actual Windows properties dialog provides its OS-supported pages. Windows Settings links are identified as handoffs. Native permission failures and asynchronous operations must not be represented as success without OS evidence.
