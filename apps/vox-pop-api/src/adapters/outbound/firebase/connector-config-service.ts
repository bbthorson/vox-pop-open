import { ConnectorConfigService } from '@vox-pop/hosted/services/connector-config';
import { firebaseConnectorConfigDependencies } from './connector-config-dependencies.js';

/**
 * Firebase-wired `ConnectorConfigService` singleton for the Vox Pop BFF.
 *
 * Per-family wiring module: as A3 lands route families one PR at a time, each
 * family gets its own small `*-service.ts` here rather than a single
 * `core-services-firebase.ts` aggregate (which would churn on every family).
 * Binds the storage-agnostic `ConnectorConfigService` from `@vox-pop/hosted`
 * to the Firebase binding in this directory.
 */
export const connectorConfigService = new ConnectorConfigService(firebaseConnectorConfigDependencies);
