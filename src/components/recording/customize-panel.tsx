import { BackgroundPicker } from "@/components/recording/background-picker";
import { CropControls } from "@/components/recording/crop-controls";
import { FaceFrameControls } from "@/components/recording/face-frame-controls";
import { LayoutPicker } from "@/components/recording/layout-picker";
import type { useScreenRecording } from "@/lib/recording/use-screen-recording";

// Every scene setting — layout, background, face cam — in one column, so
// on wide screens it sits beside the preview (see the page's grid) and
// each tweak can be watched live without scrolling. Shown before
// recording (setup + live); once the screen is shared the crop controls
// join in, since they only make sense with a real screen to trim.
export function CustomizePanel({ rec }: { rec: ReturnType<typeof useScreenRecording> }) {
  return (
    <div className="space-y-4">
      <LayoutPicker
        screenPlacement={rec.screenPlacement}
        faceFrame={rec.faceFrame}
        camOn={rec.camOn}
        onApply={rec.applyLayout}
      />

      <BackgroundPicker
        background={rec.background}
        onBackgroundChange={rec.setBackground}
        blur={rec.backgroundBlur}
        onBlurChange={rec.setBackgroundBlur}
        screenPlacement={rec.screenPlacement}
        onScreenPlacementChange={rec.setScreenPlacement}
      />

      <FaceFrameControls
        faceFrame={rec.faceFrame}
        onFaceFrameChange={rec.setFaceFrame}
        faceLabel={rec.faceLabel}
        onFaceLabelChange={rec.setFaceLabel}
        disabled={!rec.camOn}
      />

      {rec.stage === "live" && (
        <CropControls
          cropTop={rec.cropTop}
          onCropTopChange={rec.setCropTop}
          cropBottom={rec.cropBottom}
          onCropBottomChange={rec.setCropBottom}
          cropLeft={rec.cropLeft}
          onCropLeftChange={rec.setCropLeft}
          cropRight={rec.cropRight}
          onCropRightChange={rec.setCropRight}
        />
      )}
    </div>
  );
}
