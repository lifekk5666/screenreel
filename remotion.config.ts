/**
 * Note: When using the Node.JS APIs, the config file
 * doesn't apply. Instead, pass options directly to the APIs.
 *
 * All configuration options: https://remotion.dev/docs/config
 */

import { Config } from "@remotion/cli/config";
import { enableTailwind } from "@remotion/tailwind-v4";

// No setVideoImageFormat here on purpose. The studio renders through the Node API, which
// ignores this file, and that path already passes --image-format=png for finals: PNG matters
// on screen recordings (flat UI + text) where JPEG artifacts land on every hard edge. A JPEG
// setting here only ever applied to manual `remotion studio` use, so it read as if the
// shipped renders were JPEG. They never were.
Config.setOverwriteOutput(true);
Config.overrideWebpackConfig(enableTailwind);
