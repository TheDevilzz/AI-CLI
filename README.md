# NonBas AI CLI

NonBas AI CLI is a terminal coding assistant that uses a 2-stage AI pipeline:
- Planner (DeepSeek)
- Executor (Qwen)

The CLI can scan your project, generate a plan, write code changes, and apply files automatically.

## ภาษาไทย

### คุณสมบัติ
- ใช้ AI 2 ขั้นตอน: DeepSeek วางแผน + Qwen เขียนโค้ด
- รองรับการสั่งงานโดยระบุ path โปรเจกต์ในบรรทัดเดียว
- รองรับการแก้เฉพาะไฟล์ด้วย `--files`
- แสดง diff ก่อนเขียนไฟล์
- เขียนไฟล์อัตโนมัติ (Auto apply)

### วิธีติดตั้ง
1. ติดตั้ง Node.js (แนะนำเวอร์ชัน 18 ขึ้นไป)
2. เปิด Terminal แล้วรัน:

```bash
cd C:\qwen-cli
npm install
npm link
```

3. ทดสอบคำสั่ง:

```bash
nonbas
```

### วิธีใช้งาน
- เปิดโฟลเดอร์โปรเจกต์:

```bash
open C:\path\to\your-project
```

- สั่งงาน AI:

```bash
เพิ่ม API backend ด้วย Go Gin
```

- ระบุโปรเจกต์ + คำสั่งในบรรทัดเดียว:

```bash
C:\path\to\your-project เพิ่มระบบ login
```

- จำกัดให้แก้เฉพาะไฟล์ที่ต้องการ:

```bash
เพิ่ม validation --files src/app.js,src/utils.js
```

### วิธีเอา Hugging Face Token
1. ไปที่ [Hugging Face Tokens](https://huggingface.co/settings/tokens)
2. กด **New token**
3. เลือกสิทธิ์ (แนะนำ `read` หรือ `fine-grained`)
4. คัดลอก token ที่ขึ้นต้นด้วย `hf_...`
5. นำไปใส่ในไฟล์ `.env`

ตัวอย่าง `.env`:

```env
HF_TOKEN=hf_xxxxxxxxxxxxxxxxx
HF_PLANNER_MODEL=deepseek-ai/DeepSeek-V3
HF_MODEL=Qwen/Qwen2.5-Coder-32B-Instruct
NONBAS_AUTO_APPLY=true
```

### วิธีเปลี่ยน MODEL AI
แก้ค่าใน `.env`:
- Planner: `HF_PLANNER_MODEL`
- Executor: `HF_MODEL`

ตัวอย่าง:

```env
HF_PLANNER_MODEL=deepseek-ai/DeepSeek-V3
HF_MODEL=Qwen/Qwen2.5-Coder-7B-Instruct
```

## English

### Features
- Two-stage AI flow: DeepSeek as planner, Qwen as executor
- Supports direct workspace path in a single command
- Supports file-scoped edits with `--files`
- Shows diffs before writing
- Supports automatic apply

### Install
1. Install Node.js (recommended: 18+)
2. Run:

```bash
cd C:\qwen-cli
npm install
npm link
```

3. Verify command:

```bash
nonbas
```

### Usage
- Open project folder:

```bash
open C:\path\to\your-project
```

- Ask AI:

```bash
add backend API using Go Gin
```

- One-line workspace + instruction:

```bash
C:\path\to\your-project add authentication flow
```

- Limit changes to selected files:

```bash
add validation --files src/app.js,src/utils.js
```

### How to get a Hugging Face token
1. Open [Hugging Face Tokens](https://huggingface.co/settings/tokens)
2. Click **New token**
3. Choose role (`read` or `fine-grained` recommended)
4. Copy your `hf_...` token
5. Put it in `.env`

### How to change AI models
Update `.env`:
- Planner model: `HF_PLANNER_MODEL`
- Executor model: `HF_MODEL`

Example:

```env
HF_PLANNER_MODEL=deepseek-ai/DeepSeek-V3
HF_MODEL=Qwen/Qwen2.5-Coder-32B-Instruct
```

## References
- Hugging Face User Access Tokens: [docs](https://huggingface.co/docs/hub/en/security-tokens)
