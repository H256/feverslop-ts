// Where the model files of the shipped workflows come from (#1270), by the name the workflows give them. Sizes and SHA-256 as the
// hosts report them (read 2026-12-04). A file that is not listed has no known source: it is named, and put there by hand.
//
// The latent upscaler is published under another name by its author; the file is the same (the same SHA-256 as the mirrors that
// carry our name), so it is fetched from the author and saved as the workflows spell it.

export type ModelSource = {
    url: string
    bytes: number
    sha256: string
    /** the page that says what it is and under which licence */
    page: string
}

const hf = (repo: string, path: string, bytes: number, sha256: string): ModelSource => ({
    url: `https://huggingface.co/${repo}/resolve/main/${path}`,
    bytes,
    sha256,
    page: `https://huggingface.co/${repo}`,
})

export const MODEL_SOURCES: Record<string, ModelSource> = {
    'minimax_h3_image_pruned_int8_convrot.safetensors': hf(
        'Comfy-Org/MiniMax-H3-Image',
        'diffusion_models/minimax_h3_image_pruned_int8_convrot.safetensors',
        20979314802,
        '83eb140f1ff95c068f8a6886e6d3f3d0d4ab2e07bb2fe6d2ef992a51146ee622',
    ),
    'qwen3vl_32b_minimax_h3_int8_convrot.safetensors': hf(
        'Comfy-Org/MiniMax-H3',
        'text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors',
        27141342152,
        'bc2ced0fbea64757fa9acddccfc0b3f4819d1dcf1da6c124d690d368be283923',
    ),
    'minimax_h3_image_vae_fp16.safetensors': hf(
        'Comfy-Org/MiniMax-H3-Image',
        'vae/minimax_h3_image_vae_fp16.safetensors',
        1168505312,
        'd80e9c2e5cfc9844869961ff5a58c9a9e52182df6bfb30b26018dd7f348721af',
    ),
    'minimax_h3_video_vae_fp16.safetensors': hf(
        'Comfy-Org/MiniMax-H3',
        'vae/minimax_h3_video_vae_fp16.safetensors',
        5207808496,
        '7c1f131492e7eddacaac9069a61b81bdd39de5cc96561e677c5eab1cdce5e522',
    ),
    'minimax_h3_audio_vae_fp32.safetensors': hf(
        'Comfy-Org/MiniMax-H3',
        'vae/minimax_h3_audio_vae_fp32.safetensors',
        605254808,
        '8e505d95dd1561d47abd43d4238fd40d9bb1ae9e147ed0a4cba778d76ae4db48',
    ),
    'minimax_h3_ref2va_pruned_int8_convrot.safetensors': hf(
        'Comfy-Org/MiniMax-H3',
        'diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors',
        20970379616,
        '9255f52b6677845ad238f20dfaafa94727053694127ab7f255c048f0f9365779',
    ),
    'minimax_h3_fl2va_pruned_int8_convrot.safetensors': hf(
        'Comfy-Org/MiniMax-H3',
        'diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors',
        20970379616,
        'e889202c41dafb67b10d67b97f0d8541508036a6090af23425a5c2615d03c47a',
    ),
    'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors': hf(
        'Comfy-Org/MiniMax-H3',
        'loras/minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors',
        1956193000,
        '2339acdf19bfe123f46b971ea35d367a84adb85de43627e1eceafa5a5b2b111e',
    ),
    'minimax_h3_ref2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors': hf(
        'lightx2v/Minimax-h3-Turbo',
        'minimax_h3_ref2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors',
        1956193000,
        '6a56f41ab4229c9dd845b9501bbd475ee57e112d846cf2e819d534a1ae928c5a',
    ),
    'minimax_h3_latent_upscaler_3d_bf16.safetensors': hf(
        'LBH-123-AI/Minimax_h3_latent_Upscaler',
        'minimax_h3_latent_upscaler_3d_conv_v1/minimax_h3_latent_upscaler_3d_conv_v1_bf16.safetensors',
        690592992,
        '4f57821f5837f32f7142b67d815606dbd7550f194e5c769f7d6c3f83b146a5e6',
    ),
    'PRISM_DMAD_PDMD_int8.safetensors': hf(
        'OliviaRossi/Minimax-h3_Singularity-x-10Eros-Max_PRISM',
        'PRISM_DMAD_PDMD_int8.safetensors',
        20284678584,
        '948e1d56621f5e76677d515939c716ebf85de8131e4e498013c87ec9e4edba46',
    ),
    'krea2_turbo_fp8_scaled.safetensors': hf(
        'Comfy-Org/Krea-2',
        'diffusion_models/krea2_turbo_fp8_scaled.safetensors',
        13141730784,
        'eb4dd8c612cfd10f64f25b057e6e6bbcb5737c94a7372177e456dbf7579502f1',
    ),
    'qwen3vl_4b_fp8_scaled.safetensors': hf(
        'Comfy-Org/Krea-2',
        'text_encoders/qwen3vl_4b_fp8_scaled.safetensors',
        5242467968,
        '54bd5144df0bbc25dd6ccadfcb826b521445a1b06ae5a42570bdd2974ca87094',
    ),
    'qwen_image_vae.safetensors': hf(
        'Comfy-Org/Krea-2',
        'vae/qwen_image_vae.safetensors',
        253806246,
        'a70580f0213e67967ee9c95f05bb400e8fb08307e017a924bf3441223e023d1f',
    ),
    'kroma-v0.3.1-turbo-opd.safetensors': hf(
        'lodestones/Kroma',
        'kroma-v0.3.1-turbo-opd.safetensors',
        26283332880,
        '3cfb5bc847c804ea8e8f894677f7e16ebe4c9ff0f978896cc5e7eb1e64fc7d82',
    ),
    'rife_v4.26_heavy.safetensors': hf(
        'Comfy-Org/Frame-Interpolation',
        'frame_interpolation/rife_v4.26_heavy.safetensors',
        22908216,
        'd2448f68503134b8c7c5430ce6032d6c76681a9a72f0ea8e0a56c7bee813482f',
    ),
    'yue2_3b_int8_convrot.safetensors': hf(
        'Comfy-Org/YuE2',
        'checkpoints/yue2_3b_int8_convrot.safetensors',
        3960938800,
        '96fe199377309001ed8cd26a944baeee8cc31a20ba7c36d1d3c0a7e1f4149db6',
    ),
    // the author's release on GitHub; size and SHA-256 as the file mirrors on Hugging Face report them
    'RealESRGAN_x2plus.pth': {
        url: 'https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.1/RealESRGAN_x2plus.pth',
        bytes: 67061725,
        sha256: '49fafd45f8fd7aa8d31ab2a22d14d91b536c34494a5cfe31eb5d89c2fa266abb',
        page: 'https://github.com/xinntao/Real-ESRGAN',
    },
}
