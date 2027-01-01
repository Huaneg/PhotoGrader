using System.Buffers.Binary;
using System.Diagnostics;
using System.Text;

namespace PhotoGrader.Core;

/// <summary>
/// JPEG 容器的评分 / 提示词读写。
///
/// 不重编码、不碰像素：在第一个 SOS（扫描数据起点）之前插入两个私有的 APP15 段，
/// 段内是标签 + 定长 512 字节评分 JSON + CRC，以及标签 + 提示词 JSON + CRC。
/// 标准解码器会跳过不认识的 APP 段，图片照常打开；EXIF / JFIF 等原有段保持原位。
/// </summary>
internal static class JpegMetadataStore
{
    private const byte App15 = 0xEF;
    private const byte Sos = 0xDA;
    private const byte Eoi = 0xD9;

    private const string GradeTag = "PGGR";
    private const string PromptTag = "PGPR";

    private const int PayloadSize = 512;
    private const int CrcSize = 4;
    private const int TagSize = 4;

    /// <summary>评分段载荷：标签 4 + JSON 512 + CRC 4 = 520。</summary>
    private const int GradePayloadLength = TagSize + PayloadSize + CrcSize;

    private sealed class Scan
    {
        public bool Ok;
        public string? Reason;
        public long InsertOffset;
        public int Width;
        public int Height;
        public byte[]? GradePayload;
        public long GradeStart;
        public long GradeEnd;
        public byte[]? PromptPayload;
        public long PromptStart;
        public long PromptEnd;
    }

    // ---------- 读取 ----------

    public static GradeReadResult ReadGrade(string filePath)
    {
        using var stream = new FileStream(
            filePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);

        Scan scan = ScanFile(stream);
        if (!scan.Ok)
        {
            return new GradeReadResult(
                GradeStatus.Unsupported, null, stream.Length, ImageDimension.Unknown, scan.Reason);
        }

        ImageDimension dimension = new(scan.Width, scan.Height);

        if (scan.GradePayload is null)
        {
            return new GradeReadResult(
                GradeStatus.NoGrade, null, stream.Length, dimension, null)
            {
                PromptLength = scan.PromptPayload?.Length ?? 0,
            };
        }

        if (!TryParseGradePayload(scan.GradePayload, out GradeRecord? record, out string? reason, out int promptLength))
        {
            return new GradeReadResult(GradeStatus.Corrupted, null, stream.Length, dimension, reason);
        }

        return new GradeReadResult(GradeStatus.Ok, record, stream.Length, dimension, null)
        {
            PromptLength = promptLength,
        };
    }

    public static PromptReadResult ReadPrompt(string filePath)
    {
        using var stream = new FileStream(
            filePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);

        Scan scan = ScanFile(stream);
        if (!scan.Ok)
        {
            return new PromptReadResult(PromptStatus.Unsupported, null, null, 0, scan.Reason);
        }

        GradeRecord? grade = null;
        if (scan.GradePayload is not null
            && TryParseGradePayload(scan.GradePayload, out GradeRecord? parsed, out _, out _))
        {
            grade = parsed;
        }

        if (scan.PromptPayload is null)
        {
            return new PromptReadResult(PromptStatus.NoPrompt, null, grade, 0, null);
        }

        if (!TryParsePromptPayload(scan.PromptPayload, out PromptRecord? record, out string? reason))
        {
            return new PromptReadResult(
                PromptStatus.Corrupted, null, grade, scan.PromptPayload.Length, reason);
        }

        return new PromptReadResult(
            PromptStatus.Ok, record, grade, scan.PromptPayload.Length, null);
    }

    // ---------- 写入 ----------

    public static GradeWriteResult WriteGrade(string filePath, GradeRecord record)
    {
        ArgumentNullException.ThrowIfNull(record);

        Stopwatch stopwatch = Stopwatch.StartNew();
        bool created = false;
        Scan scan;
        byte[]? newGradeSegment = null;
        byte[]? newPromptSegment = null;

        using (var stream = new FileStream(filePath, FileMode.Open, FileAccess.ReadWrite, FileShare.Read))
        {
            scan = ScanFile(stream);
            if (!scan.Ok)
            {
                throw new GradeStoreException($"不是可识别的 JPEG（{scan.Reason}）：{filePath}");
            }

            int promptLength = scan.PromptPayload?.Length ?? 0;
            byte[] payload = BuildGradePayload(record, promptLength);

            if (scan.GradePayload is not null)
            {
                // 已有评分段，定长原地覆盖，不触碰提示词与像素
                stream.Seek(scan.GradeStart + 4, SeekOrigin.Begin);
                stream.Write(payload);
                stream.Flush(flushToDisk: true);
            }
            else
            {
                newGradeSegment = BuildSegment(App15, payload);
                if (scan.PromptPayload is not null)
                {
                    newPromptSegment = BuildSegment(App15, scan.PromptPayload);
                }

                created = true;
            }
        }

        // 重写必须在原句柄关闭之后进行：Windows 不允许对已打开的文件做改名替换
        if (newGradeSegment is not null)
        {
            RewriteWithSegments(filePath, scan.InsertOffset, scan, newGradeSegment, newPromptSegment);
        }

        stopwatch.Stop();

        GradeReadResult check = ReadGrade(filePath);
        if (!check.HasGrade || !check.Record!.SameGradeAs(record))
        {
            throw new GradeStoreException(
                $"写入后回读校验失败：{filePath}（状态 {check.Status}，{check.Detail ?? "数值不一致"}）");
        }

        return new GradeWriteResult(created, GradePayloadLength, stopwatch.Elapsed);
    }

    public static PromptWriteResult WritePrompt(string filePath, PromptRecord record)
    {
        ArgumentNullException.ThrowIfNull(record);

        Stopwatch stopwatch = Stopwatch.StartNew();
        byte[] promptPayload = BuildPromptPayload(record);
        long fileLength;

        Scan scan;
        byte[]? newGradeSegment = null;
        byte[]? newPromptSegment = null;

        using (var stream = new FileStream(filePath, FileMode.Open, FileAccess.ReadWrite, FileShare.Read))
        {
            scan = ScanFile(stream);
            if (!scan.Ok)
            {
                throw new PromptStoreException($"不是可识别的 JPEG（{scan.Reason}）：{filePath}");
            }

            GradeRecord grade = new();
            if (scan.GradePayload is not null
                && TryParseGradePayload(scan.GradePayload, out GradeRecord? parsed, out _, out _))
            {
                grade = parsed!;
            }

            byte[] gradePayload = BuildGradePayload(grade, promptPayload.Length);

            if (scan.PromptPayload is not null
                && scan.GradePayload is not null
                && scan.PromptPayload.Length == promptPayload.Length)
            {
                // 长度不变：原地覆盖提示词段；评分段里的 pl 也无需变化
                stream.Seek(scan.PromptStart + 4, SeekOrigin.Begin);
                stream.Write(promptPayload);
                stream.Flush(flushToDisk: true);
            }
            else
            {
                newGradeSegment = BuildSegment(App15, gradePayload);
                newPromptSegment = BuildSegment(App15, promptPayload);
            }
        }

        if (newGradeSegment is not null)
        {
            RewriteWithSegments(filePath, scan.InsertOffset, scan, newGradeSegment, newPromptSegment!);
        }

        fileLength = new FileInfo(filePath).Length;

        stopwatch.Stop();

        PromptReadResult check = ReadPrompt(filePath);
        if (!check.HasPrompt || !string.Equals(check.Record!.Prompt, record.Prompt, StringComparison.Ordinal))
        {
            throw new PromptStoreException(
                $"写入后回读校验失败：{filePath}（状态 {check.Status}，{check.Detail ?? "内容不一致"}）");
        }

        return new PromptWriteResult(promptPayload.Length, fileLength, stopwatch.Elapsed);
    }

    // ---------- 扫描 ----------

    private static Scan ScanFile(Stream stream)
    {
        var scan = new Scan();

        long length = stream.Length;
        if (length < 4)
        {
            scan.Reason = "文件长度不足";
            return scan;
        }

        Span<byte> soi = stackalloc byte[2];
        stream.Position = 0;
        stream.ReadExactly(soi);
        if (soi[0] != 0xFF || soi[1] != 0xD8)
        {
            scan.Reason = "缺少 SOI 标记";
            return scan;
        }

        long pos = 2;
        byte[] lengthBytes = new byte[2];
        byte[] tagBytes = new byte[TagSize];
        byte[] frameBytes = new byte[5];

        while (pos + 1 < length)
        {
            stream.Position = pos;
            int b0 = stream.ReadByte();
            if (b0 < 0) break;
            if (b0 != 0xFF)
            {
                pos++;
                continue;
            }

            int b1 = stream.ReadByte();
            if (b1 < 0) break;
            byte code = (byte)b1;

            if (code == 0x00)
            {
                pos += 2;
                continue;
            }

            if (code == Sos || code == Eoi)
            {
                scan.InsertOffset = pos;
                scan.Ok = true;
                return scan;
            }

            if (code == 0xFF)
            {
                // 标记前的填充字节：只前进一个 FF，让下一个 FF 重新配对标头
                pos += 1;
                continue;
            }

            if (code == 0x01 || (code >= 0xD0 && code <= 0xD7))
            {
                pos += 2;
                continue;
            }

            if (pos + 4 > length) break;
            stream.Position = pos + 2;
            stream.ReadExactly(lengthBytes);
            int segmentLength = BinaryPrimitives.ReadUInt16BigEndian(lengthBytes);
            if (segmentLength < 2 || pos + 2 + segmentLength > length)
            {
                scan.Reason = "段长度异常";
                return scan;
            }

            long payloadOffset = pos + 4;
            int payloadLength = segmentLength - 2;

            if (code == App15 && payloadLength >= TagSize)
            {
                stream.Position = payloadOffset;
                stream.ReadExactly(tagBytes);

                byte[]? payload = ReadBytes(stream, payloadOffset, payloadLength);

                if (tagBytes.AsSpan().SequenceEqual("PGGR"u8))
                {
                    scan.GradePayload = payload;
                    scan.GradeStart = pos;
                    scan.GradeEnd = pos + 2 + segmentLength;
                }
                else if (tagBytes.AsSpan().SequenceEqual("PGPR"u8))
                {
                    scan.PromptPayload = payload;
                    scan.PromptStart = pos;
                    scan.PromptEnd = pos + 2 + segmentLength;
                }
            }
            else if (IsStartOfFrame(code) && payloadLength >= 5)
            {
                stream.Position = payloadOffset;
                stream.ReadExactly(frameBytes);
                scan.Height = BinaryPrimitives.ReadUInt16BigEndian(frameBytes.AsSpan(1, 2));
                scan.Width = BinaryPrimitives.ReadUInt16BigEndian(frameBytes.AsSpan(3, 2));
            }

            pos += 2 + segmentLength;
        }

        scan.Reason = "未找到 SOS 标记";
        return scan;
    }

    private static bool IsStartOfFrame(byte code) => code is
        0xC0 or 0xC1 or 0xC2 or 0xC3 or 0xC5 or 0xC6 or 0xC7
        or 0xC9 or 0xCA or 0xCB or 0xCD or 0xCE or 0xCF;

    private static byte[] ReadBytes(Stream stream, long offset, int count)
    {
        byte[] buffer = new byte[count];
        stream.Position = offset;
        stream.ReadExactly(buffer);
        return buffer;
    }

    // ---------- 载荷 ----------

    private static byte[] BuildGradePayload(GradeRecord record, int promptLength)
    {
        byte[] json = GradeJsonCodec.Serialize(record, promptLength);
        if (json.Length > PayloadSize)
        {
            throw new GradeStoreException(
                $"评分载荷超出容量：{json.Length} 字节，上限 {PayloadSize} 字节。");
        }

        byte[] payload = new byte[GradePayloadLength];
        Encoding.ASCII.GetBytes(GradeTag).CopyTo(payload, 0);
        json.CopyTo(payload, TagSize);
        for (int i = TagSize + json.Length; i < TagSize + PayloadSize; i++) payload[i] = (byte)' ';

        uint crc = Crc32.Compute(payload.AsSpan(0, TagSize + PayloadSize));
        BinaryPrimitives.WriteUInt32BigEndian(payload.AsSpan(TagSize + PayloadSize, 4), crc);
        return payload;
    }

    private static bool TryParseGradePayload(
        byte[] payload,
        out GradeRecord? record,
        out string? reason,
        out int promptLength)
    {
        record = null;
        reason = null;
        promptLength = 0;

        if (payload.Length != GradePayloadLength)
        {
            reason = $"评分段长度异常：{payload.Length}";
            return false;
        }

        if (!payload.AsSpan(0, TagSize).SequenceEqual("PGGR"u8))
        {
            reason = "评分段标签不匹配";
            return false;
        }

        uint stored = BinaryPrimitives.ReadUInt32BigEndian(payload.AsSpan(TagSize + PayloadSize, 4));
        if (stored != Crc32.Compute(payload.AsSpan(0, TagSize + PayloadSize)))
        {
            reason = "评分段 CRC 校验失败";
            return false;
        }

        return GradeJsonCodec.TryDeserialize(
            payload.AsSpan(TagSize, PayloadSize), out record, out reason, out promptLength);
    }

    private static byte[] BuildPromptPayload(PromptRecord record)
    {
        byte[] json = PngPromptCodec.SerializePayload(record);
        byte[] payload = new byte[TagSize + json.Length + CrcSize];
        Encoding.ASCII.GetBytes(PromptTag).CopyTo(payload, 0);
        json.CopyTo(payload, TagSize);

        uint crc = Crc32.Compute(Encoding.ASCII.GetBytes(PromptTag), json);
        BinaryPrimitives.WriteUInt32BigEndian(payload.AsSpan(TagSize + json.Length, 4), crc);
        return payload;
    }

    private static bool TryParsePromptPayload(
        byte[] payload,
        out PromptRecord? record,
        out string? reason)
    {
        record = null;
        reason = null;

        if (payload.Length < TagSize + CrcSize)
        {
            reason = "提示词段长度不足";
            return false;
        }

        if (!payload.AsSpan(0, TagSize).SequenceEqual("PGPR"u8))
        {
            reason = "提示词段标签不匹配";
            return false;
        }

        int jsonLength = payload.Length - TagSize - CrcSize;
        uint stored = BinaryPrimitives.ReadUInt32BigEndian(payload.AsSpan(TagSize + jsonLength, 4));
        uint actual = Crc32.Compute(payload.AsSpan(0, TagSize + jsonLength));
        if (stored != actual)
        {
            reason = "提示词段 CRC 校验失败";
            return false;
        }

        return PngPromptCodec.TryDeserializePayload(
            payload.AsSpan(TagSize, jsonLength), out record, out reason);
    }

    private static byte[] BuildSegment(byte marker, byte[] payload)
    {
        byte[] segment = new byte[4 + payload.Length];
        segment[0] = 0xFF;
        segment[1] = marker;
        BinaryPrimitives.WriteUInt16BigEndian(segment.AsSpan(2, 2), (ushort)(payload.Length + 2));
        payload.CopyTo(segment, 4);
        return segment;
    }

    // ---------- 重写 ----------

    /// <summary>
    /// 保留原有段与全部扫描数据，只在第一个 SOS 之前插入我们的段；
    /// 原有同名段会被剔除，避免重复。整文件重写但不重编码像素。
    /// </summary>
    private static void RewriteWithSegments(
        string filePath,
        long insertOffset,
        Scan scan,
        byte[] gradeSegment,
        byte[]? promptSegment)
    {
        DateTime lastWrite = File.GetLastWriteTimeUtc(filePath);
        DateTime creation = File.GetCreationTimeUtc(filePath);

        string temp = filePath + ".pg_tmp";

        try
        {
            using (var source = new FileStream(
                       filePath, FileMode.Open, FileAccess.Read, FileShare.Read))
            using (var target = new FileStream(
                       temp, FileMode.Create, FileAccess.Write, FileShare.None))
            {
                // 拷贝 [0, insert) 区间，跳过旧的评分 / 提示词段
                long copied = 0;
                foreach ((long start, long end) in Ours(scan))
                {
                    if (start < 0 || end <= start || start >= insertOffset) continue;
                    long stop = Math.Min(start, insertOffset);
                    CopyRange(source, target, copied, stop - copied);
                    copied = Math.Min(end, insertOffset);
                }

                CopyRange(source, target, copied, insertOffset - copied);

                target.Write(gradeSegment);
                if (promptSegment is not null) target.Write(promptSegment);

                CopyRange(source, target, insertOffset, source.Length - insertOffset);
                target.Flush(flushToDisk: true);
            }

            File.Move(temp, filePath, overwrite: true);
            File.SetLastWriteTimeUtc(filePath, lastWrite);
            File.SetCreationTimeUtc(filePath, creation);
        }
        catch
        {
            try { if (File.Exists(temp)) File.Delete(temp); } catch { /* 清理失败不影响主流程 */ }
            throw;
        }
    }

    private static IEnumerable<(long Start, long End)> Ours(Scan scan)
    {
        if (scan.GradePayload is not null) yield return (scan.GradeStart, scan.GradeEnd);
        if (scan.PromptPayload is not null) yield return (scan.PromptStart, scan.PromptEnd);
    }

    private static void CopyRange(Stream source, Stream target, long from, long count)
    {
        if (count <= 0) return;

        source.Position = from;
        byte[] buffer = new byte[81920];
        long remaining = count;
        while (remaining > 0)
        {
            int read = source.Read(buffer, 0, (int)Math.Min(buffer.Length, remaining));
            if (read <= 0) throw new IOException("读取源文件时提前结束");
            target.Write(buffer, 0, read);
            remaining -= read;
        }
    }
}
