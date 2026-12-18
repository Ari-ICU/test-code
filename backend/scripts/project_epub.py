"""Read text in EPUB spine order or write a self-contained Khmer EPUB 3."""
import datetime
import io
import json
import posixpath
import sys
import urllib.parse
import xml.etree.ElementTree as ET
import zipfile
from html import escape


def read_book(data, docx=False):
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        names = z.namelist()
        if len(names) > 3000 or len(names) != len(set(names)):
            raise ValueError("Invalid archive inventory")
        remaining = 16 * 1024**2

        def xml(name):
            nonlocal remaining
            if name.startswith("/") or "\\" in name or ".." in name.split("/"):
                raise ValueError("Invalid path")
            size = z.getinfo(name).file_size
            if size > remaining or size > 4 * 1024**2:
                raise ValueError("Document too large")
            remaining -= size
            text = z.read(name).decode("utf-8-sig")
            if "\0" in text or "<!ENTITY" in text.upper():
                raise ValueError("Unsafe XML")
            return ET.fromstring(text)

        if docx:
            body = xml("word/document.xml").find("{*}body")
            chapters = []
            for paragraph in body:
                if paragraph.tag.endswith("}sectPr"):
                    continue
                if not paragraph.tag.endswith("}p") or any(
                    node.tag.split("}")[-1] in {"drawing", "object", "del", "ins", "footnoteReference", "pict"}
                    for node in paragraph.iter()
                ):
                    raise ValueError("Only plain paragraphs supported")
                style = paragraph.find("{*}pPr/{*}pStyle")
                heading = style is not None and any(
                    v.lower() in {"heading1", "title"} for v in style.attrib.values()
                )
                value = "".join(
                    node.text or "" if node.tag.endswith("}t") else
                    "\n" if node.tag.endswith("}br") else "\t" if node.tag.endswith("}tab") else ""
                    for node in paragraph.iter()
                )
                if heading and value.strip():
                    chapters.append({"title": value, "paragraphs": []})
                else:
                    if not chapters and not value.strip():
                        continue
                    if not chapters:
                        chapters.append({"paragraphs": []})
                    chapters[-1]["paragraphs"].append(value)
            return json.dumps({"chapters": chapters}, ensure_ascii=False).encode()

        root = xml("META-INF/container.xml").find(".//{*}rootfile").attrib["full-path"]
        package = xml(root)
        manifest = {i.get("id"): i for i in package.findall(".//{*}manifest/{*}item")}
        chapters = []
        for ref in package.findall(".//{*}spine/{*}itemref"):
            item = manifest[ref.get("idref")]
            if "nav" in item.get("properties", "").split():
                continue
            src = urllib.parse.unquote(item.get("href").split("#")[0])
            doc = xml(posixpath.normpath(posixpath.join(posixpath.dirname(root), src)))
            body = doc.find(".//{*}body")
            paragraphs = []
            title = ""
            for node in body.iter():
                tag = node.tag.split("}")[-1]
                if tag == "hr":
                    paragraphs.append("***")
                if tag not in ("h1","h2","h3","h4","h5","h6","p","li","pre"):
                    continue
                if tag == "li" and node.find(".//{*}p") is not None:
                    continue
                text = "".join(node.itertext()).strip()
                if not text:
                    continue
                if tag.startswith("h") and not paragraphs and not title:
                    title = text
                else:
                    paragraphs.append(text)
            if not (paragraphs or title):
                raise ValueError("Unsupported chapter structure")
            chapters.append(dict(title=title, paragraphs=paragraphs))
        return json.dumps(dict(chapters=chapters, metadata={
            key: package.findtext(".//{*}metadata/{*}"+key, "") for key in ("creator","title","language","identifier")
        }), ensure_ascii=False).encode()


def write_book(book):
    output = io.BytesIO()
    title = escape(book["title"])
    creator = escape(str(book.get("metadata", {}).get("creator", "")))
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    head = '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="km"><head><title>'+title+'</title><style>body{line-height:1.9;white-space:pre-wrap}</style></head><body>'
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("mimetype", "application/epub+zip", zipfile.ZIP_STORED)
        z.writestr("META-INF/container.xml", '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
        manifest, spine, toc = [], [], []
        for i, ch in enumerate(book["chapters"], 1):
            name = f"c{i}"
            manifest.append(f'<item id="{name}" href="{name}.xhtml" media-type="application/xhtml+xml"/>')
            spine.append(f'<itemref idref="{name}"/>')
            label = escape(ch["title"]) or f"ជំពូក {i}"
            toc.append(f'<li><a href="{name}.xhtml">{label}</a></li>')
            body = f"<h1>{label}</h1>" if ch["title"] else ""
            for text in ch["paragraphs"]:
                body += "<hr/>" if text == "***" else "<p>"+escape(text)+"</p>"
            z.writestr(name+".xhtml", head+body+"</body></html>")
        z.writestr("nav.xhtml", head+'<nav epub:type="toc"><ol>'+"".join(toc)+'</ol></nav></body></html>')
        z.writestr("book.opf", f'''<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">{escape(book["id"])}</dc:identifier>
<dc:title>{title}</dc:title><dc:language>km</dc:language><dc:creator>{creator}</dc:creator>
<meta property="dcterms:modified">{stamp}</meta></metadata>
<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>{"".join(manifest)}</manifest>
<spine>{"".join(spine)}</spine></package>''')
    return output.getvalue()


if __name__ == "__main__":
    payload = sys.stdin.buffer.read()
    sys.stdout.buffer.write(read_book(payload, sys.argv[1] == "docx") if sys.argv[1] in {"docx", "read"} else write_book(json.loads(payload)))
