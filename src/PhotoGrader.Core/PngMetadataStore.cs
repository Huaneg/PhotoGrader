using System.Buffers.Binary;
using System.Diagnostics;

namespace PhotoGrader.Core;

/// <summary>
/// PNG 容器的评分 / 提示词读写。
///
/// 文件尾部布局（从后往前）：
/// <code>
///   ...像素数据... │ [提示词块 pGpX（可变长，可选）] │ [评分 iTXt 块 524] │ [IEND 12]
/// </code>
/// 评分块仍固定在「文件长度 − 536」，所以评分读取与覆盖依旧是一次定位；
/// 提示词块的字节数记录在评分块的 pl 字段里，据此可直接定位，无需扫描文件。
/// </summary>
internal static class PngMetadataStore
{
    /// <summary>头部读取长度：签名 8 + IHDR 长度 4 + 类型 4 + 宽 4 + 高 4。</summary>
    private const int HeaderSize = 24;

    public static GradeReadResult ReadGrade(string filePath)
    {
        using var stream = new FileStream(
            filePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);

        long length = stream.Length;
        if (length < HeaderSize)
        {
            return new GradeReadResult(
                GradeStatus.Unsupported, null, length, ImageDimension.Unknown, "文件长度不足");
        }

        Span<byte> header = stackalloc byte[HeaderSize];
        stream.ReadExactly(header);

        if (!header[..8].SequenceEqual(ImageContainers.PngSignature))
        {
            return new GradeReadResult(
                GradeStatus.Unsupported, null, length, ImageDimension.Unknown, "不是 PNG 文件");
        }

        ImageDimension dimension = ReadDimension(header);

        if (length < PngTailCodec.TailSize)
        {
            return new GradeReadResult(
                GradeStatus.Unsupported, null, length, dimension,
                $"文件仅 {length} 字节，不足以容纳 {PngTailCodec.TailSize} 字节的评分块");
        }

        Span<byte> tail = stackalloc byte[PngTailCodec.TailSize];
        stream.Seek(-PngTailCodec.TailSize, SeekOrigin.End);
        stream.ReadExactly(tail);

        if (PngTailCodec.TryParse(tail, out GradeRecord? record, out string? reason, out int promptLength))
        {
            return new GradeReadResult(
                GradeStatus.Ok, record, length - PngTailCodec.ChunkSize, dimension, null)
            {
                PromptLength = promptLength,
            };
        }

        if (PngTailCodec.EndsWithIend(tail) && !PngTailCodec.LooksLikeOurBlock(tail))
        {
            // 干净的 PNG，从未写过评分
            return new GradeReadResult(GradeStatus.NoGrade, null, length, dimension, null);
        }

        return new GradeReadResult(
            GradeStatus.Corrupted, null, length - PngTailCodec.ChunkSize, dimension, reason);
    }

    public static GradeWriteResult WriteGrade(string filePath, GradeRecord record)
    {
        ArgumentNullException.ThrowIfNull(record);

        Stopwatch stopwatch = Stopwatch.StartNew();
        bool created;
        int bytesWritten;

        using (var stream = new FileStream(filePath, FileMode.Open, FileAccess.ReadWrite, FileShare.Read))
        {
            long length = stream.Length;
            if (length < PngTailCodec.IendSize + ImageContainers.PngSignature.Length)
            {
                throw new GradeStoreException($"文件过小，不是有效 PNG：{filePath}");
            }

            Span<byte> signature = stackalloc byte[8];
            stream.ReadExactly(signature);
            if (!signature.SequenceEqual(ImageContainers.PngSignature))
            {
                throw new GradeStoreException($"不是 PNG 文件：{filePath}");
            }

            bool overwritable = false;
            int promptLength = 0;

            if (length >= PngTailCodec.TailSize)
            {
                Span<byte> probe = stackalloc byte[PngTailCodec.TailSize];
                stream.Seek(-PngTailCodec.TailSize, SeekOrigin.End);
                stream.ReadExactly(probe);
                overwritable = PngTailCodec.IsOverwritable(probe);

                if (overwritable)
                {
                    if (!PngTailCodec.TryParse(probe, out _, out string? reason, out int existing))
                    {
                        // 评分块损坏时无从得知提示词块长度，强行覆盖会让提示词变成孤儿数据
                        throw new GradeStoreException(
                            $"评分块损坏（{reason}），为免丢失提示词已拒绝写入：{filePath}");
                    }

                    promptLength = existing;
                }
                else if (PngTailCodec.LooksLikeOurBlock(probe))
                {
                    throw new GradeStoreException(
                        $"文件尾部存在非本软件写入的 iTXt 块，已拒绝覆盖：{filePath}");
                }
            }

            byte[] tail = PngTailCodec.Build(record, promptLength);

            if (overwritable)
            {
                // 原地覆盖：只写 524 字节，提示词块与 IEND 都不动
                stream.Seek(-PngTailCodec.TailSize, SeekOrigin.End);
                stream.Write(tail, 0, PngTailCodec.ChunkSize);
                created = false;
                bytesWritten = PngTailCodec.ChunkSize;
            }
            else
            {
                // 首次写入：确认末尾是 IEND，再在其前方插入评分块
                Span<byte> lastChunk = stackalloc byte[PngTailCodec.IendSize];
                stream.Seek(-PngTailCodec.IendSize, SeekOrigin.End);
                stream.ReadExactly(lastChunk);
                if (!lastChunk.SequenceEqual(PngTailCodec.IendBytes))
                {
                    throw new GradeStoreException($"PNG 结尾不是 IEND，已拒绝写入：{filePath}");
                }

                stream.Seek(-PngTailCodec.IendSize, SeekOrigin.End);
                stream.Write(tail, 0, PngTailCodec.TailSize);
                created = true;
                bytesWritten = PngTailCodec.TailSize;
            }

            stream.Flush(flushToDisk: true);
        }

        stopwatch.Stop();

        // 写入后回读校验，避免掉电或磁盘异常导致的静默损坏
        GradeReadResult check = ReadGrade(filePath);
        if (!check.HasGrade || !check.Record!.SameGradeAs(record))
        {
            throw new GradeStoreException(
                $"写入后回读校验失败：{filePath}（状态 {check.Status}，{check.Detail ?? "数值不一致"}）");
        }

        return new GradeWriteResult(created, bytesWritten, stopwatch.Elapsed);
    }

    public static PromptReadResult ReadPrompt(string filePath)
    {
        using var stream = new FileStream(
            filePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);

        long length = stream.Length;
        if (length < PngTailCodec.TailSize)
        {
            return new PromptReadResult(
                PromptStatus.NoPrompt, null, null, 0, "文件过小，不含提示词块");
        }

        Span<byte> tail = stackalloc byte[PngTailCodec.TailSize];
        stream.Seek(-PngTailCodec.TailSize, SeekOrigin.End);
        stream.ReadExactly(tail);

        if (!PngTailCodec.EndsWithIend(tail) || !PngTailCodec.LooksLikeOurBlock(tail))
        {
            return new PromptReadResult(PromptStatus.NoPrompt, null, null, 0, null);
        }

        if (!PngTailCodec.TryParse(tail, out GradeRecord? grade, out string? reason, out int promptLength))
        {
            return new PromptReadResult(PromptStatus.Corrupted, null, null, 0, reason);
        }

        if (promptLength <= 0)
        {
            return new PromptReadResult(PromptStatus.NoPrompt, null, grade, 0, null);
        }

        if (length < PngTailCodec.TailSize + promptLength)
        {
            return new PromptReadResult(
                PromptStatus.Corrupted, null, grade, promptLength, "提示词块超出文件范围");
        }

        byte[] block = new byte[promptLength];
        stream.Seek(-(PngTailCodec.TailSize + promptLength), SeekOrigin.End);
        stream.ReadExactly(block);

        if (!PngPromptCodec.TryParse(block, out PromptRecord? record, out string? promptReason))
        {
            return new PromptReadResult(PromptStatus.Corrupted, null, grade, promptLength, promptReason);
        }

        return new PromptReadResult(PromptStatus.Ok, record, grade, promptLength, null);
    }

    public static PromptWriteResult WritePrompt(string filePath, PromptRecord record)
    {
        ArgumentNullException.ThrowIfNull(record);

        Stopwatch stopwatch = Stopwatch.StartNew();
        byte[] promptBlock = PngPromptCodec.Build(record);
        long fileLength;

        using (var stream = new FileStream(filePath, FileMode.Open, FileAccess.ReadWrite, FileShare.Read))
        {
            long length = stream.Length;
            if (length < ImageContainers.PngSignature.Length + PngTailCodec.IendSize)
            {
                throw new PromptStoreException($"文件过小，不是有效 PNG：{filePath}");
            }

            Span<byte> signature = stackalloc byte[8];
            stream.ReadExactly(signature);
            if (!signature.SequenceEqual(ImageContainers.PngSignature))
            {
                throw new PromptStoreException($"不是 PNG 文件：{filePath}");
            }

            int existingPromptLength = 0;
            bool hasGrade = false;
            GradeRecord grade = new();
            long baseLength;

            if (length >= PngTailCodec.TailSize)
            {
                Span<byte> existingTail = stackalloc byte[PngTailCodec.TailSize];
                stream.Seek(-PngTailCodec.TailSize, SeekOrigin.End);
                stream.ReadExactly(existingTail);

                if (!PngTailCodec.EndsWithIend(existingTail))
                {
                    throw new PromptStoreException($"PNG 结尾不是 IEND，已拒绝写入：{filePath}");
                }

                if (PngTailCodec.IsOverwritable(existingTail))
                {
                    if (!PngTailCodec.TryParse(existingTail, out GradeRecord? parsed, out string? reason, out int existing))
                    {
                        throw new PromptStoreException($"评分块损坏（{reason}），已拒绝写入：{filePath}");
                    }

                    grade = parsed!;
                    hasGrade = true;
                    existingPromptLength = existing;
                    baseLength = length - PngTailCodec.TailSize;
                }
                else if (PngTailCodec.LooksLikeOurBlock(existingTail))
                {
                    throw new PromptStoreException($"文件尾部存在非本软件写入的 iTXt 块，已拒绝覆盖：{filePath}");
                }
                else
                {
                    baseLength = length - PngTailCodec.IendSize;
                }
            }
            else
            {
                Span<byte> lastChunk = stackalloc byte[PngTailCodec.IendSize];
                stream.Seek(-PngTailCodec.IendSize, SeekOrigin.End);
                stream.ReadExactly(lastChunk);
                if (!lastChunk.SequenceEqual(PngTailCodec.IendBytes))
                {
                    throw new PromptStoreException($"PNG 结尾不是 IEND，已拒绝写入：{filePath}");
                }

                baseLength = length - PngTailCodec.IendSize;
            }

            long promptStart = baseLength - existingPromptLength;
            if (promptStart < ImageContainers.PngSignature.Length)
            {
                throw new PromptStoreException($"提示词块位置异常：{promptStart}");
            }

            byte[] tail = PngTailCodec.Build(hasGrade ? grade : new GradeRecord(), promptBlock.Length);

            stream.Seek(promptStart, SeekOrigin.Begin);
            stream.Write(promptBlock);
            stream.Write(tail);
            stream.SetLength(promptStart + promptBlock.Length + tail.Length);
            stream.Flush(flushToDisk: true);

            fileLength = stream.Length;
        }

        stopwatch.Stop();

        PromptReadResult check = ReadPrompt(filePath);
        if (!check.HasPrompt || !string.Equals(check.Record!.Prompt, record.Prompt, StringComparison.Ordinal))
        {
            throw new PromptStoreException(
                $"写入后回读校验失败：{filePath}（状态 {check.Status}，{check.Detail ?? "内容不一致"}）");
        }

        return new PromptWriteResult(promptBlock.Length, fileLength, stopwatch.Elapsed);
    }

    private static ImageDimension ReadDimension(ReadOnlySpan<byte> header)
    {
        if (header.Length < HeaderSize) return ImageDimension.Unknown;
        if (!header.Slice(12, 4).SequenceEqual("IHDR"u8)) return ImageDimension.Unknown;

        int width = BinaryPrimitives.ReadInt32BigEndian(header.Slice(16, 4));
        int height = BinaryPrimitives.ReadInt32BigEndian(header.Slice(20, 4));

        return width > 0 && height > 0
            ? new ImageDimension(width, height)
            : ImageDimension.Unknown;
    }
}
