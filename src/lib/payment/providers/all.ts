/**
 * Registers every payment adapter in one import.
 *
 * Routes import this module instead of importing each provider by hand, so a
 * new provider is added here once and every route picks it up.
 */

import './paymob';
import './fawry';
import './xpay';
import './kashier';
