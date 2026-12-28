// Runs each test and hook in a ProxyZone, which fakeAsync and waitForAsync need. zone.js ships the
// patch apart from zone.js/testing, which is all the unit-test builder adds to the polyfills.
import 'zone.js/plugins/vitest-patch';
