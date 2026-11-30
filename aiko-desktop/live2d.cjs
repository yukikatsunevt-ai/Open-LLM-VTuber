const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

function importModel(backend, manifestPath) {
  const root = fs.realpathSync(path.dirname(manifestPath));
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8").replace(/^\uFEFF/, ""));
  const files = manifest.FileReferences;
  if (manifest.Version !== 3 || !files?.Moc || !files.Textures?.length) {
    throw new Error("Choose a Cubism 3 or newer .model3.json file with its model and textures.");
  }

  const motions = Object.values(files.Motions ?? {}).flat();
  const references = new Set([
    files.Moc, ...files.Textures, files.Physics, files.Pose, files.DisplayInfo, files.UserData,
    ...(files.Expressions ?? []).map(expression => expression.File),
    ...motions.flatMap(motion => [motion.File, motion.Sound])
  ].filter(Boolean));
  const assets = [...references].map(reference => {
    if (typeof reference !== "string" || reference.includes("\\") ||
        reference.split("/").some(part => !part || part === "." || part === ".." || /[:?#%]/.test(part))) {
      throw new Error("Unsupported Live2D asset path: " + reference);
    }
    const source = fs.realpathSync(path.join(root, reference));
    const relative = path.relative(root, source);
    if (relative.startsWith(".." + path.sep) || path.isAbsolute(relative) || !fs.statSync(source).isFile()) {
      throw new Error("Live2D assets must be files within the model folder.");
    }
    return { source, reference };
  });

  const name = path.basename(manifestPath).replace(/\.model3\.json$/i, "");
  const id = "aiko-" + randomUUID();
  const dictionary = path.join(backend, "model_dict.json");
  const models = JSON.parse(fs.readFileSync(dictionary, "utf8").replace(/^\uFEFF/, ""));
  const destination = path.join(backend, "live2d-models", id);
  const temporaryDictionary = dictionary + "." + id + ".tmp";
  fs.mkdirSync(destination);
  try {
    for (const { source, reference } of assets) {
      const target = path.join(destination, reference);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(source, target);
    }
    fs.writeFileSync(path.join(destination, id + ".model3.json"), JSON.stringify(manifest));
    models.push({
      name: id, description: name, url: "/live2d-models/" + id + "/" + id + ".model3.json",
      kScale: 0.5, initialXshift: 0, initialYshift: 0, kXOffset: 1150,
      idleMotionGroupName: Object.keys(files.Motions ?? {}).find(group => /^idle$/i.test(group)) ?? "Idle",
      emotionMap: {}, tapMotions: {}
    });
    fs.writeFileSync(temporaryDictionary, JSON.stringify(models, null, 2));
    fs.renameSync(temporaryDictionary, dictionary);
  } catch (error) {
    fs.rmSync(temporaryDictionary, { force: true });
    fs.rmSync(destination, { recursive: true, force: true });
    throw error;
  }
  return { id, name };
}

module.exports = { importModel };
