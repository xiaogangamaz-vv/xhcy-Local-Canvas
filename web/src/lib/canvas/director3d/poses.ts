import { createNeutralPose, type DirectorPose } from "./scene";

// 角色姿势预设与关节元数据（纯数据）。角度为弧度，语义见 scene.ts DirectorPose：
// pitch 正值 = 向前（角色朝 +Z 时手臂/腿前摆、躯干前倾、头低下），spread 正值 = 手臂外张。
// 预设名/关节名是目录数据（中英双语字段），不进 i18n 资源，与道具目录同口径。

export type DirectorPosePreset = {
    id: string;
    nameZh: string;
    nameEn: string;
    pose: DirectorPose;
};

function preset(id: string, nameZh: string, nameEn: string, patch: Partial<DirectorPose>): DirectorPosePreset {
    return { id, nameZh, nameEn, pose: { ...createNeutralPose(), ...patch } };
}

export const DIRECTOR_POSE_PRESETS: DirectorPosePreset[] = [
    preset("stand", "站立", "Stand", {}),
    preset("walk", "行走", "Walk", { armLeftPitch: 0.55, armRightPitch: -0.55, legLeftPitch: -0.5, legRightPitch: 0.55, torsoPitch: 0.08 }),
    preset("run", "奔跑", "Run", { armLeftPitch: 1.0, armRightPitch: -0.8, legLeftPitch: -0.9, legRightPitch: 1.05, torsoPitch: 0.32, headPitch: -0.12 }),
    // 坐下：大腿前抬至水平；脚底离地属正常（配合椅子高度摆位，可关地面吸附微调 Y）。
    preset("sit", "坐下", "Sit", { legLeftPitch: 1.45, legRightPitch: 1.45, armLeftPitch: 0.35, armRightPitch: 0.35, torsoPitch: 0.06 }),
    preset("wave", "挥手", "Wave", { armRightPitch: 2.85, armRightSpread: 0.45, headYaw: 0.15 }),
    preset("point", "指向", "Point", { armRightPitch: 1.5, armRightSpread: 0.05, headYaw: 0.1, torsoPitch: 0.05 }),
    preset("bow", "鞠躬", "Bow", { torsoPitch: 0.85, headPitch: 0.35, armLeftPitch: -0.25, armRightPitch: -0.25 }),
    preset("crouch", "蹲下", "Crouch", { legLeftPitch: 1.9, legRightPitch: 1.9, torsoPitch: 0.55, armLeftPitch: 0.7, armRightPitch: 0.7, headPitch: -0.25 }),
    preset("cheer", "欢呼", "Cheer", { armLeftPitch: 2.9, armRightPitch: 2.9, armLeftSpread: 0.5, armRightSpread: 0.5, headPitch: -0.3, torsoPitch: -0.08 }),
    preset("think", "思考", "Think", { headPitch: 0.38, headYaw: -0.2, armRightPitch: 0.95, armRightSpread: -0.35, armLeftPitch: 0.45, armLeftSpread: -0.2, torsoPitch: 0.1 }),
];

export const DIRECTOR_JOINTS: Array<{ key: keyof DirectorPose; nameZh: string; nameEn: string; minDeg: number; maxDeg: number }> = [
    { key: "headPitch", nameZh: "头俯仰", nameEn: "Head pitch", minDeg: -60, maxDeg: 80 },
    { key: "headYaw", nameZh: "头左右转", nameEn: "Head yaw", minDeg: -80, maxDeg: 80 },
    { key: "torsoPitch", nameZh: "躯干前倾", nameEn: "Torso lean", minDeg: -30, maxDeg: 90 },
    { key: "armLeftPitch", nameZh: "左臂前后摆", nameEn: "Left arm swing", minDeg: -120, maxDeg: 180 },
    { key: "armRightPitch", nameZh: "右臂前后摆", nameEn: "Right arm swing", minDeg: -120, maxDeg: 180 },
    { key: "armLeftSpread", nameZh: "左臂外张", nameEn: "Left arm spread", minDeg: -60, maxDeg: 120 },
    { key: "armRightSpread", nameZh: "右臂外张", nameEn: "Right arm spread", minDeg: -60, maxDeg: 120 },
    { key: "legLeftPitch", nameZh: "左腿前后摆", nameEn: "Left leg swing", minDeg: -90, maxDeg: 130 },
    { key: "legRightPitch", nameZh: "右腿前后摆", nameEn: "Right leg swing", minDeg: -90, maxDeg: 130 },
];
