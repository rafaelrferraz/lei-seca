import json
import sys
import subprocess
from pathlib import Path

def importar(legislacao, novas):
    pasta = Path(__file__).resolve().parent
    catalogo = json.loads(
        (pasta / "dados/leis.json").read_text(encoding="utf-8")
    )

    lei = next(
        (l for l in catalogo if l["id"] == legislacao),
        None
    )

    if lei is None:
        raise ValueError("Legislação não cadastrada.")

    arquivo = pasta / lei["arquivo"]
    atuais = json.loads(arquivo.read_text(encoding="utf-8"))

    campos = {
        "id", "bloco", "tema", "dispositivo",
        "afirmativa", "gabarito", "explicacao"
    }

    def normalizar(texto):
        return " ".join(texto.lower().split())

    existentes = {
        normalizar(q["afirmativa"]) for q in atuais
    }

    ids = {q["id"] for q in atuais}
    adicionadas = []
    ignoradas = 0

    for q in novas:
        if set(q) != campos:
            raise ValueError(f"Campos inválidos: {q}")

        if type(q["gabarito"]) is not bool:
            raise ValueError("Gabarito deve ser true ou false.")

        if type(q["id"]) is not int:
            raise ValueError("ID deve ser inteiro.")

        for campo in campos - {"id", "gabarito"}:
            if not isinstance(q[campo], str) or not q[campo].strip():
                raise ValueError(f"Campo inválido: {campo}")

        if not q["afirmativa"].startswith(q["dispositivo"]):
            raise ValueError("Referência do dispositivo divergente.")

        chave = normalizar(q["afirmativa"])

        if chave in existentes:
            ignoradas += 1
            continue

        if q["id"] in ids:
            raise ValueError(f"ID duplicado: {q['id']}")

        existentes.add(chave)
        ids.add(q["id"])
        adicionadas.append(q)

    if not adicionadas:
        print("Nenhuma questão nova.")
        return

    atuais.extend(adicionadas)

    temporario = arquivo.with_suffix(".tmp")
    temporario.write_text(
        json.dumps(atuais, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8"
    )
    temporario.replace(arquivo)

    print(f"Incluídas: {len(adicionadas)}")
    print(f"Duplicadas ignoradas: {ignoradas}")
    print(f"Total da legislação: {len(atuais)}")

    subprocess.run(
        ["git", "add", lei["arquivo"], "dados/leis.json"],
        cwd=pasta, check=True
    )

    subprocess.run(
        ["git", "commit", "-m",
         f"{lei['sigla']}: adiciona {len(adicionadas)} questões"],
        cwd=pasta, check=True
    )

    subprocess.run(
        ["git", "push", "origin", "main"],
        cwd=pasta, check=True
    )

    print("PUBLICAÇÃO ENVIADA AO GITHUB!")

if __name__ == "__main__":
    importar(sys.argv[1], json.load(sys.stdin))
