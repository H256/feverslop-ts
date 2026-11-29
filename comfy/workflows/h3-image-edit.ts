// A reference picture redrawn in the project's look (#1228): MiniMax H3 Image edits the picture it is given - image_1 of its
// conditioning is the picture to edit, <Picture 1> in the prompt. Width and height 0: the size of the picture it edits.
import {afterCleanup, dyn, type ImageEditWorkflowOptions, withInputs, WorkflowBuilder, type WorkflowResult} from '../helpers.ts'

export default function h3ImageEdit(opts: ImageEditWorkflowOptions): WorkflowResult {
    const wf = new WorkflowBuilder()

    const model = wf.UNETLoader({unet_name: 'minimax_h3_image_pruned_int8_convrot.safetensors', weight_dtype: 'default'})
    const clip = wf.CLIPLoader({clip_name: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors', type: 'minimax', device: 'default'})
    const vae = wf.VAELoader({vae_name: 'minimax_h3_image_vae_fp16.safetensors'})
    const picture = wf.LoadImage({image: dyn(opts.image)})

    const conditioning = withInputs(wf, wf.MiniMaxH3ImageConditioning({prompt: opts.prompt, width: 0, height: 0, clip: clip.CLIP, vae: vae.VAE}), {
        'images.image_1': picture.IMAGE,
    })
    const negative = wf.ConditioningZeroOut({conditioning: conditioning.positive})

    const sampled = wf.KSampler({
        seed: opts.seed,
        steps: 6,
        cfg: 1,
        sampler_name: 'euler',
        scheduler: 'simple',
        denoise: 1,
        model: model.MODEL,
        positive: conditioning.positive,
        negative: negative.CONDITIONING,
        latent_image: conditioning.LATENT,
    })
    const decoded = wf.VAEDecode({samples: sampled.LATENT, vae: vae.VAE})
    const save = wf.SaveImage({filename_prefix: opts.filenamePrefix, images: afterCleanup(wf, decoded.IMAGE, {offload_model: true, offload_cache: true})})

    return {workflow: wf, output: save.__id}
}
