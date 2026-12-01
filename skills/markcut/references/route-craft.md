# Route Craft

Load for GPS-backed geography, place orientation, animated routes and camera
motion. Author native map scenes in video.md; use
[map grammar and examples](../docs/map-dynamic-camera.md) for exact parameters,
tweens, per-leg modes, waypoints and overlays. The project owns story/evidence.

| View | Use |
|---|---|
| overview | Establish location with center and gentle camera tween. |
| route | Animate provider-computed road geometry between verified stops, auto-fit and optional photo markers. |
| cinematic | Follow camera; native map tilt is illustrative, not actual drone footage or guaranteed 3D terrain. |
| streetview | Real available panorama; verify coverage before using. |

Use views that advance the story. A single verified stop can support overview
without inventing a journey. Distinguish measured GPS from Google Directions
geometry, preserve provider provenance and use verified travel modes;
default DRIVING is not evidence of a vehicle. Follow ordinary project source
and publication authorization, without a separate GPS-specific approval gate.

## Framing and motion

- Leave route center/zoom unset for auto-fit of the full resolved road path;
  current framing reserves approximately 19% per axis. Check portrait fit,
  labels, caption safe areas and attribution.
- Duration means screen seconds, not ETA. Example:
  `routeAnimation:{startHold:0.5,endHold:0.7,easing:easeInOut}` on an 8s scene.
  Holds are bounded by the renderer. Movement follows road distance and
  leg allocation uses estimated travel time; explicit waypoint dwell overrides
  global ease.
- For cinematic, shorten the route when necessary; headingFollow:false and
  gentle heading tween can reduce abrupt turns. Tilt 20–35 degrees and zoom
  13–14 are illustrative, adjust to actual geography. A Street View pan of
  30–60 degrees over 3–4s is an example, not a preset.
- Keep narration, captions and BGM in the main document; don't cover credits.

## Verify

Use configured Google Maps credentials, never keys in Markdown or Git.
Native maps need working Maps JavaScript and relevant Directions/Routes
coverage; streetview needs a real StreetViewPanorama, not the static REST API.
Billing, quota, restrictions and missing coverage can cause provider failures.
Do not silently substitute schematic visuals for requested Google imagery.

Run markcut verify video.md then inspect actual map playback and representative
start/middle/end frames. Confirm loaded tiles/panorama, motion, labels, route
fit and attribution. Hosted cached map clips are disposable preview artifacts,
not a separate editorial source. Missing keys, ApiProjectMapError, fatal
provider errors and black/frozen frames are failures. Verify CLI render and
hosted preview independently. See [troubleshooting](preview-troubleshooting.md).
