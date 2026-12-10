// Validates every *.wgsl.js module string against a real WGSL implementation.
// Run via `npm test`; needs deno on PATH for its WebGPU (naga) support.
// Chunks declare no bindings, so each one compiles standalone, alongside the
// hdr and default velocity chunks for those requiring them, and all of them
// compile together. Pass modules also go through render pipeline creation, which
// is where override constants are resolved: once with defaults, then with every
// preset, or with HDR input.
import { packageUrl, shaders } from "../scripts/packages.js";

const dirUrl = packageUrl("wgsl");
const { PRESETS, chunks } = await import(new URL("index.js", dirUrl).href);

const adapter = await navigator.gpu.requestAdapter();

if (!adapter) {
  console.error("no WebGPU adapter available");
  Deno.exit(1);
}

const device = await adapter.requestDevice();

const validate = async (create) => {
  device.pushErrorScope("validation");
  const result = create();
  const messages = result.getCompilationInfo
    ? (await result.getCompilationInfo()).messages.filter(
        ({ type }) => type === "error",
      )
    : [];
  const scope = await device.popErrorScope();
  return [
    ...messages.map(
      ({ lineNum, linePos, message }) => `${lineNum}:${linePos} ${message}`,
    ),
    ...(scope ? [scope.message] : []),
  ];
};

const pipeline = (module, constants) =>
  device.createRenderPipeline({
    layout: "auto",
    vertex: {
      module,
      buffers: [
        {
          arrayStride: 8,
          attributes: [{ shaderLocation: 0, offset: 0, format: "float32x2" }],
        },
      ],
      constants,
    },
    fragment: {
      module,
      targets: [{ format: "rgba8unorm" }],
      constants,
    },
  });

const HDR_CONSTANTS = { SMAA_HDR_INPUT: 1 };
const VARIANTS = { blend: [HDR_CONSTANTS], resolve: [HDR_CONSTANTS] };

let failed = 0;

const report = (name, errors) => {
  if (errors.length) {
    failed++;
    console.error(`✘ ${name}`);
    for (const error of errors) console.error(`  ${error}`);
  } else {
    console.log(`✔ ${name}`);
  }
};

for (const file of shaders("wgsl")) {
  const { default: source } = await import(new URL(`${file}.js`, dirUrl).href);
  const isMissing = (name) =>
    source.includes(`${name}(`) && !source.includes(`fn ${name}(`);
  const code = [
    isMissing("smaaCompressColor") ? chunks.hdr : "",
    isMissing("smaaDecodeVelocity") ? chunks.velocity : "",
    source,
  ].join("");

  let module;
  const errors = await validate(
    () => (module = device.createShaderModule({ code })),
  );

  if (!errors.length && /(^|\/)smaa-/.test(file)) {
    const pass = file.match(/smaa-(\w+)/)[1];
    const variants = [
      {},
      ...Object.values(PRESETS)
        .map((preset) => preset[pass])
        .filter(Boolean),
      ...(VARIANTS[pass] ?? []),
    ];
    for (const constants of variants) {
      errors.push(...(await validate(() => pipeline(module, constants))));
    }
  }

  report(file, errors);
}

report(
  "all chunks together",
  await validate(() =>
    device.createShaderModule({ code: Object.values(chunks).join("\n") }),
  ),
);

Deno.exit(failed);
