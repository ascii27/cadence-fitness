/**
 * Meal / label photos: capture or pick, then downscale before upload (cost and
 * bandwidth). The local copy is deleted as soon as the flow is done, unless the
 * user saves the meal (then it's uploaded first, and still deleted locally).
 */
import { File } from "expo-file-system";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";

/** Longest side sent to the vision model; larger images only cost more. */
export const MAX_SIDE = 1568;
export const JPEG_QUALITY = 0.7;

export class PermissionDenied extends Error {}

export async function pickPhoto(source: "camera" | "library"): Promise<ImagePicker.ImagePickerAsset | null> {
  if (source === "camera") {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) throw new PermissionDenied("Camera access is off. Turn it on in Settings → Cadence, or choose a photo instead.");
    const res = await ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: 1, exif: false });
    return res.canceled ? null : (res.assets[0] ?? null);
  }
  const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 1, exif: false });
  return res.canceled ? null : (res.assets[0] ?? null);
}

/** Target size keeping the aspect ratio, never upscaling. */
export function downscaleSize(width: number, height: number, maxSide = MAX_SIDE): { width: number } | { height: number } | null {
  if (Math.max(width, height) <= maxSide) return null;
  return width >= height ? { width: maxSide } : { height: maxSide };
}

export async function downscale(asset: { uri: string; width: number; height: number }): Promise<string> {
  const ctx = ImageManipulator.manipulate(asset.uri);
  const size = downscaleSize(asset.width, asset.height);
  if (size) ctx.resize(size);
  const image = await ctx.renderAsync();
  const out = await image.saveAsync({ compress: JPEG_QUALITY, format: SaveFormat.JPEG });
  return out.uri;
}

export function deleteLocal(uri: string): void {
  try {
    const f = new File(uri);
    if (f.exists) f.delete();
  } catch {
    /* already gone, or outside our sandbox (library originals are never touched) */
  }
}
