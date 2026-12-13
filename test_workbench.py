"""Business regressions exercised through the same HTTP endpoints as the workbench."""
import csv
import io
import json
import os
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest.mock import patch

from openpyxl import Workbook, load_workbook

import app as service
import database as db
from backup import backup


class WorkbenchTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.env = patch.multiple(db, HOME=root, ARCHIVE=root/"archive", PG="")
        self.env.start()
        service.setup()
        self.client = service.app.test_client()

    def tearDown(self):
        self.env.stop()
        self.tmp.cleanup()

    def upload(self, data, filename="lot.csv", opts="{}"):
        response = self.client.post("/api/preview", data={"options":opts,"file":(io.BytesIO(data),filename)})
        response.request.input_stream.close()
        return response

    def commit(self, draft, **overrides):
        args = {"token":draft["token"],"project":"P","test_type":"DFT AC Test",**overrides}
        receipt = self.client.post("/api/submit", json=args)
        self.assertEqual(receipt.status_code,200,receipt.get_data(as_text=True))
        while db.work_one():
            pass
        return self.client.get("/api/jobs/"+args["token"]).json

    def analysis(self, groups, **opts):
        result = self.client.post("/api/analyze",json={"groups":groups,**opts})
        self.assertEqual(result.status_code,200,result.get_data(as_text=True)[:300])
        return result.json

    def stage_sample(self):
        raw = (b"Parameter,Unit,PID-1,PID-2,PID-3\nLOT_ID,,L,L,L\nWAFER_ID,,W,W,W\n"
               b"DIE_X,,0,0,1\nDIE_Y,,0,0,1\nSITE,,A,B,C\n"
               b"Vmin,vol.,1.25,1.10,\nVmin,vol.,1.2,1.3,ERR\nTemp,degC,25,-40,0\n")
        draft = self.upload(raw, opts='{"unit_map":{"vol.":"V"}}').json
        self.assertEqual(draft["duplicate_names"], 1)
        self.assertEqual(self.commit(draft)["state"], "completed")
        return draft["token"]

    def test_partial_curve_never_passes_and_fail_dominates(self):
        run = self.stage_sample()
        curve = dict(run=run, rows=[7, 8], curve="Both", unit="mV", low="1200")
        data = self.analysis([curve])
        self.assertEqual([d["status"] for d in data["dies"]], ["Fail", "Unknown"])
        points = data["groups"][0]["points"]
        partial = self.analysis([curve], subset=[points[0]["record_id"]])
        self.assertEqual(partial["groups"][0]["dies"], partial["dies"])
        die = partial["dies"][0]
        self.assertEqual((die["present"], die["expected"], die["status"]), (1, 2, "Unknown"))
        self.assertIn("Missing 1", die["reason"])
        for ids, expected in [([0, 3], "Pass"), ([1], "Fail")]:
            result = self.analysis([curve], subset=[points[i]["record_id"] for i in ids])
            self.assertEqual(result["dies"][0]["status"], expected)

    def test_stable_mixed_export_and_scope(self):
        run = self.stage_sample()
        a = dict(run=run, row=7, unit="mV", low="1200")
        b = dict(run=run, rows=[7, 8], unit="V", curve="Both")
        headers = []
        for groups in ([a, b], [b, a]):
            result = self.analysis(groups)
            for fmt in ("csv", "xlsx"):
                response = self.client.post("/api/export", json=dict(snapshot=result["snapshot"], format=fmt))
                if fmt == "csv":
                    data = list(csv.reader(io.StringIO(response.data.decode("utf-8-sig"))))
                else:
                    data = list(load_workbook(io.BytesIO(response.data))["Measurements"].values)
                headers.append(list(data[0]))
                rows = [dict(zip(data[0], r)) for r in data[1:]]
                self.assertEqual(len(rows), 9)
                self.assertEqual(sum(r["curve"] == "Both" for r in rows), 6)
                self.assertEqual({r["original_unit"] for r in rows}, {"vol."})
                self.assertEqual({r["source_unit"] for r in rows}, {"V"})
                self.assertEqual({r["site"] for r in rows}, {"A", "B", "C"})
        self.assertTrue(all(h == headers[0] for h in headers))
        denied = self.client.post("/api/export", json=dict(snapshot=result["snapshot"], scope="hidden"))
        self.assertEqual(denied.status_code, 400)
        failed = self.client.post("/api/export", json=dict(snapshot=result["snapshot"], scope="failed"))
        self.assertEqual([r["source_cell"] for r in csv.DictReader(io.StringIO(failed.data.decode("utf-8-sig")))], ["D7"])
        rid = result["groups"][1]["points"][1]["record_id"]
        response = self.client.post("/api/export", json=dict(snapshot=result["snapshot"], scope="hidden",
                                                             group_ids={"1":[rid]}))
        row, = csv.DictReader(io.StringIO(response.data.decode("utf-8-sig")))
        self.assertEqual((row["group_id"],row["export_scope"],row["source_cell"]), ("2","hidden","D7"))

    def test_engineering_units_and_limits(self):
        from decimal import Decimal
        from engineering_units import conversion, convert_value
        for unit, target, value, expected in [
            ("mA", "MA", "1", "1e-9"), ("uA", "nA", "1", "1000"), ("μs", "ps", "1", "1e6"),
            ("MΩ", "mΩ", "1", "1e9"), ("kΩ", "Ω", "2", "2000"), ("mW", "W", "2", ".002"),
            ("%", "ppm", "1", "10000"), ("ratio", "%", "0.3", "30"),
            ("°C", "K", "-40", "233.15"), ("K", "degC", "273.15", "0"),
            ("hz", "MHz", "1000000", "1"), ("mHz", "MHz", "1", "1e-9")]:
            self.assertEqual(convert_value(Decimal(value), conversion(unit, target)), Decimal(expected))
        for pair in [("vol.","V"), ("","V"), ("s","mV"), ("MHz","mA")]:
            with self.assertRaises(ValueError):
                conversion(*pair)
        run = self.stage_sample()
        temp = self.analysis([dict(run=run,row=9,unit="K",low="233.15",high="298.15")])
        self.assertEqual(temp["groups"][0]["counts"], {"Pass":3})

    def test_quality_and_comparison_verification(self):
        run = self.stage_sample()
        a = dict(run=run,row=7,unit="V")
        b = dict(run=run,row=8,unit="mV")
        data = self.analysis([a,b])
        self.assertEqual(data["groups"][0]["points"][0]["reason"], "No limits set")
        self.assertEqual(data["groups"][0]["points"][2]["quality"], "Missing")
        self.assertEqual(data["groups"][1]["points"][2]["quality"], "Invalid")
        a.update(low="1.2",matched=True,linked=True)
        b.update(low="1200",matched=True,linked=True)
        def check():
            return self.client.post("/api/analyze",json=dict(groups=[a,b])).status_code
        self.assertEqual(check(), 400)
        a["verification"] = b["verification"] = "Engineer verified"
        self.assertEqual(check(), 200)
        b["low"] = "1300"
        self.assertEqual(check(), 400)

    def test_reference_retest_and_snapshot(self):
        data=(db.ROOT/"example_data.csv").read_bytes()
        preview=self.upload(data).json
        self.assertEqual((preview["n"],preview["dies"],preview["quality"]["valid"]),(3024,72,217728))
        self.assertEqual(self.commit(preview)["state"],"completed")
        self.assertEqual(self.commit(preview)["state"],"completed")
        g={"run":preview["token"],"row":12,"unit":"MHz","low":"520"}
        snapshot=self.analysis([g])
        hits=[p for p in snapshot["groups"][0]["points"] if p["status"]=="Fail"]
        self.assertEqual([(p["pid"],p["die_x"],p["die_y"]) for p in hits],[("PID-18",-5,-2)])
        second=self.analysis([{**g,"low":"530"}])
        self.assertEqual(second["groups"][0]["counts"],{"Pass":62,"Fail":10})
        self.assertEqual(sum("rank" in p for p in second["groups"][0]["points"]),72)
        only=self.analysis([{**g,"low":"530"}],rerank=True)
        self.assertEqual(sum("rank" in p for p in only["groups"][0]["points"]),10)
        fail_ids=[p["record_id"] for p in hits]
        for fmt in ("csv","xlsx"):
            response=self.client.post("/api/export",json={"snapshot":snapshot["snapshot"],"ids":fail_ids,"format":fmt})
            self.assertEqual(response.status_code,200)
            if fmt=="xlsx":
                wb=load_workbook(io.BytesIO(response.data),read_only=True)
                head,row=list(wb["Measurements"].values)
                out=dict(zip(head,row))
                self.assertIsInstance(out["value"],float)
                wb.close()
            else:
                out,=list(csv.DictReader(io.StringIO(response.data.decode("utf-8-sig"))))
            self.assertEqual(out["pid"],"PID-18")
            self.assertEqual(float(out["low_limit"]),520)
        other=self.upload(data).json
        self.assertEqual(self.commit(other)["state"],"failed")
        self.assertEqual(self.commit(other,postfix="R2")["state"],"completed")
        self.assertEqual(len(self.client.get("/api/catalog").json),2)

    def test_pooled_dc_curves_and_source_export(self):
        draft=self.upload((db.ROOT/"example_data_DC.csv").read_bytes(),"dc.csv").json
        self.assertEqual(self.commit(draft,test_type="DFT DC Test")["state"],"completed")
        run=draft["token"]
        params=self.client.get("/api/parameters/"+run).json
        def groups(indices):
            return [dict(run=run,curve=vt,unit="vol.",rows=[
                p["rownum"] for p in params if p["name"].split("_")[-4]==vt and
                p["name"].split("_")[-3] in indices]) for vt in ("EL","S","L","UL","ULLL","LLL")]
        for indices,n in [("0123",288),("01",144)]:
            gs=groups(indices);gs[0]["rows"].append(gs[0]["rows"][0])
            view=self.analysis(gs)
            for g in view["groups"]:
                pts=sorted(g["points"],key=lambda p:p["rank"])
                self.assertEqual([p["rank"] for p in pts],list(range(1,n+1)))
                self.assertEqual(pts[0]["probability"],.5/n)
                self.assertEqual([float(p["value"]) for p in pts],sorted(float(p["value"]) for p in pts))
                self.assertEqual(len({p["pid"] for p in pts}),72)
                self.assertEqual(len({p["record_id"] for p in pts}),n)
        group=view["groups"][0]
        resp=self.client.post("/api/export",json={"snapshot":view["snapshot"],"group_ids":{
            "0":[p["record_id"] for p in group["points"]]}})
        exported=list(csv.DictReader(io.StringIO(resp.data.decode("utf-8-sig"))))
        self.assertEqual(len(exported),144)
        self.assertEqual({p["curve"] for p in exported},{"EL"})
        self.assertEqual(len({p["raw_parameter"] for p in exported}),2)
        self.assertEqual(len({p["source_cell"] for p in exported}),144)
        self.assertEqual(self.client.post("/api/analyze",json={"groups":[dict(gs[0],unit="Hz")]}).status_code,400)

    def test_custom_metric_batch_is_atomic_and_repeatable(self):
        draft = self.upload((db.ROOT/"example_data_DC.csv").read_bytes(), "dc.csv").json
        self.assertEqual(self.commit(draft, test_type="DFT DC Test")["state"], "completed")
        run = draft["token"]
        url = "/api/custom-metrics/" + run
        specs = {}
        for item in self.client.get("/api/parameters/" + run).json:
            vt, index = item["name"].split("_")[-4:-2]
            name = vt + ("_POR" if index in ("0", "1") else "_PM")
            specs.setdefault(name, dict(name=name, unit=item["unit"], rows=[]))["rows"].append(item["rownum"])
        groups = list(specs.values())
        for invalid in [dict(groups[1], rows=[9999]), dict(groups[1], unit="Hz"),
                        dict(groups[1], name=groups[0]["name"])]:
            self.assertEqual(self.client.post(url+"/batch", json=[groups[0],invalid]).status_code, 400)
            self.assertEqual(self.client.get(url).json, [])
        single = self.client.post(url, json=groups[0]).json["id"]
        ids = self.client.post(url+"/batch", json=groups).json["ids"]
        self.assertEqual(ids[0], single)
        self.assertEqual(len(set(ids)), 14)
        self.assertEqual(self.client.post(url+"/batch", json=groups).json["ids"], ids)
        self.assertEqual({r["name"]:r["rows"] for r in self.client.get(url).json},
                         {name:spec["rows"] for name,spec in specs.items()})

    def test_model_preview_scope_repair_and_save(self):
        raw = b"Parameter,Unit,PID-1\nLOT_ID,,L\nWAFER_ID,,W\nrise_A,ns,873\nfall_A,ns,845\nrise_B,ns,747\nrate,Hz,114\n"
        draft = self.upload(raw).json
        self.assertEqual(self.commit(draft)["state"], "completed")
        url = "/api/custom-metrics/" + draft["token"]
        spec = {"rule":"Combine rise and fall for channel A", "rows":[4,5], "unit":"ns"}
        expected = {"name":"channel_A", "rows":[4,5]}
        messages = []

        class Provider(BaseHTTPRequestHandler):
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                messages.append((self.path, self.headers.get("Authorization"), body))
                if "response_format" in body:
                    self.send_error(400, "Unsupported response_format")
                    return
                # The first proposal references a real row excluded by the caller's filter.
                group = expected if len(body["messages"]) > 2 else dict(expected, rows=[4,6])
                content = json.dumps({"groups":[group]})
                self.send_response(200)
                self.end_headers()
                self.wfile.write(json.dumps({"choices":[{"message":{"content":content}}]}).encode())

            def log_message(self, *args):
                pass

        with HTTPServer(("127.0.0.1", 0), Provider) as provider:
            thread = threading.Thread(target=provider.serve_forever)
            thread.start()
            try:
                with patch.dict(os.environ, SILICON_LLM_MODEL="test-model", SILICON_LLM_API_KEY="test-key",
                                SILICON_LLM_BASE_URL=f"http://127.0.0.1:{provider.server_port}/v1"):
                    response = self.client.post(url+"/propose", json=spec)
            finally:
                provider.shutdown()
                thread.join()
        self.assertEqual(response.json, {"groups":[{"curve":"channel_A", "rows":[4,5]}]})
        self.assertEqual(len(messages), 4)
        path, auth, request = messages[0]
        self.assertEqual((path, auth, request["model"]), ("/v1/chat/completions", "Bearer test-key", "test-model"))
        sent = json.loads(request["messages"][1]["content"])
        self.assertEqual(sent, {"rule":spec["rule"], "candidates":[
            dict(row=4, name="rise_A", attrs={}, unit="ns"), dict(row=5, name="fall_A", attrs={}, unit="ns")]})
        self.assertEqual(self.client.get(url).json, [])
        self.assertEqual(self.client.post(url+"/batch", json=[dict(expected, unit="ns")]).status_code, 200)
        curve, = self.analysis([dict(run=draft["token"], unit="ns", **response.json["groups"][0])])["groups"]
        self.assertEqual(len(curve["points"]), 2)

        with patch("grouping_agent.chat_completion", return_value='{"question":"Which channel?"}') as chat:
            for rows in ([999], [4,7], [4,4], []):
                self.assertEqual(self.client.post(url+"/propose", json=dict(spec, rows=rows)).status_code, 400)
            chat.assert_not_called()
            self.assertEqual(self.client.post(url+"/propose", json=spec).json, {"question":"Which channel?"})
        with patch("grouping_agent.chat_completion", return_value='{"groups":[{"name":"bad","rows":[true]}]}') as chat:
            self.assertEqual(self.client.post(url+"/propose", json=spec).status_code, 502)
            self.assertEqual(chat.call_count, 2)

    def test_rename_first_run_and_revise(self):
        raw = b"Parameter,Unit,PID-1\nLOT_ID,,L\nWAFER_ID,,W\nfirst,Hz,10\n"
        first = self.upload(raw).json
        self.assertEqual(self.commit(first)["state"], "completed")
        self.assertEqual(self.commit(self.upload(raw).json, postfix="R2")["state"], "completed")
        url = "/api/runs/" + first["token"] + "/rename"
        for invalid in (" ", "R2"):
            self.assertEqual(self.client.post(url, json={"name":invalid}).status_code, 400)
        self.assertEqual(self.client.post(url, json={"name":"Baseline"}).status_code, 200)
        revision = self.upload(raw).json
        self.assertEqual(self.commit(revision, revise=True, postfix="Baseline")["state"], "completed")
        versions = [r for r in self.client.get("/api/catalog").json if r["run"] == first["token"]]
        self.assertEqual([(r["id"], r["postfix"]) for r in versions],
                         [(first["token"], "Baseline"), (revision["token"], "Baseline")])

    def test_metric_library_and_scoped_deletion(self):
        raw=b"Parameter,Unit,PID-1\nLOT_ID,,L\nWAFER_ID,,W\nfirst,Hz,10\nsecond,Hz,20\n"
        def publish(data=raw,**options):
            draft=self.upload(data).json
            self.assertEqual(self.commit(draft,**options)["state"],"completed")
            return draft["token"]
        run=publish(postfix="Baseline")
        other=publish(project="Other")
        url="/api/custom-metrics/"+run
        definition={"name":"combined","rows":[4,5],"unit":"Hz"}
        metric_id=self.client.post(url,json=definition).json["id"]
        self.assertEqual(self.client.get(url).json[0]["rows"],[4,5])
        self.assertEqual(self.client.post(url,json=definition).status_code,400)
        self.assertEqual(self.client.get("/api/custom-metrics/"+other).json,[])
        self.client.post(url+"/"+metric_id+"/delete",json={})
        self.assertEqual(self.client.get(url).json,[])
        self.assertEqual(len(self.client.get("/api/parameters/"+run).json),2)
        self.client.post(url,json=definition)
        g={"run":run,"row":4}
        self.assertEqual(len(self.analysis([g]*20)["groups"]),20)
        self.assertEqual(self.client.post("/api/analyze",json={"groups":[g]*21}).status_code,400)
        wafer="/api/wafer/"+run
        old=self.client.get(wafer+"/deletion").json
        second=publish(postfix="R2")
        publish(revise=True,postfix="Baseline")
        different_test=publish(test_type="DFT DC Test")
        self.assertEqual(self.client.post(wafer+"/delete",json={}).status_code,400)
        self.assertEqual(self.client.post(wafer+"/delete",json=old).status_code,400)
        self.client.post("/api/views",json={"name":"mixed","groups":[g,{"run":other,"row":5}]})
        scope=self.client.get(wafer+"/deletion").json
        self.assertEqual((scope["mode"],len(scope["runs"]),len(scope["revisions"])),("run",1,2))
        self.assertEqual(self.client.post(wafer+"/delete",json=scope).status_code,200)
        self.assertEqual({r["id"] for r in self.client.get("/api/catalog").json},{other,second,different_test})
        third=publish(postfix="R3")
        wafer="/api/wafer/"+second
        scope=self.client.get(wafer+"/deletion?scope=test").json
        self.assertEqual(set(scope["revisions"]),{second,third})
        self.assertEqual(self.client.post(wafer+"/delete",json=scope).status_code,200)
        self.assertEqual({r["id"] for r in self.client.get("/api/catalog").json},{other,different_test})
        self.assertEqual(self.client.get(url).json,[])
        self.assertEqual(self.client.get("/api/views").json[0]["groups"],[{"run":other,"row":5}])
        self.assertEqual(self.client.post("/api/analyze",json={"groups":[g]}).status_code,400)

    def test_excel_conflicts_revision_and_unknown(self):
        wb=Workbook();ws=wb.active;ws.title="AC"
        for r in [["Unit","Parameter","Cell Name","PID-2","PID-1"],["","LOT_ID","","L","L"],
                  ["","WAFER_ID","","W","W"],["","DIE_X","",1,0],["","DIE_Y","",0,0],
                  ["Hz","ND2_Measure","C","10.0000000000000001","10.0"],
                  ["%","ratio","C","ERR",None]]:
            ws.append(r)
        buf=io.BytesIO();wb.save(buf)
        opts='{"columns":{"Cell Name":"cell"},"overrides":{"#6":{"metric":"speed"}}}'
        d=self.upload(buf.getvalue(),"A.xlsx",opts).json
        self.assertEqual(d["quality"],{"valid":2,"missing":1,"invalid":1})
        self.assertEqual(self.commit(d)["state"],"completed")
        g={"run":d["token"],"row":6,"high":"10"}
        b={"run":d["token"],"row":7,"low":"0"}
        result=self.analysis([g,b])
        self.assertEqual(result["groups"][0]["counts"],{"Pass":1,"Fail":1})
        self.assertEqual(result["groups"][0]["attrs"]["cell"],"C")
        self.assertEqual([s["status"] for s in result["dies"]],["Fail","Unknown"])
        revision=self.upload(buf.getvalue(),"A.xlsx").json
        self.assertEqual(self.commit(revision,revise=True)["state"],"completed")
        catalog=self.client.get("/api/catalog").json
        self.assertEqual([r["version"] for r in catalog],[1,2])
        self.assertEqual(catalog[0]["latest"],2)
        self.assertEqual(self.analysis([g])["groups"][0]["common"]["metric"],"speed")
        new=self.analysis([{**g,"run":revision["token"]}])["groups"][0]["common"]
        self.assertEqual(new["metric"],"ND2_Measure")
        self.assertEqual(new["run_id"],g["run"])
        self.assertNotEqual(new["revision_id"],g["run"])

    def test_bad_identity_cancel_and_invalid_rule(self):
        raw=b"Parameter,PID-1,PID-2\nLOT_ID,L,L\nWAFER_ID,W,Z\nM,0,10\n"
        self.assertEqual(self.upload(raw).status_code,400)
        d=self.upload(raw.replace(b"W,Z",b"W,W")).json
        self.client.post("/api/submit",json={"token":d["token"],"project":"P","test_type":"T"})
        self.assertEqual(self.client.post("/api/jobs/"+d["token"]+"/cancel").json["state"],"canceled")
        self.assertFalse(db.work_one())
        self.assertEqual(self.client.get("/api/catalog").json,[])
        good=self.upload(raw.replace(b"W,Z",b"W,W")).json
        self.commit(good)
        invalid=self.client.post("/api/analyze",json={"groups":[{"run":good["token"],"row":4,"low":"1","high":"0"}]})
        self.assertEqual(invalid.status_code,400)
        ok=self.analysis([{"run":good["token"],"row":4}])
        self.assertEqual(ok["groups"][0]["counts"],{"Unknown":2})

    def test_legacy_import_states_upgrade_and_resume(self):
        raw=b"Parameter,PID-1\nLOT_ID,L\nWAFER_ID,W\nM,9\n"
        legacy_states = (
            ("\u6392\u961f", "queued"),
            ("\u89e3\u6790\u4e2d", "processing"),
            ("\u5b8c\u6210", "completed"),
            ("\u5931\u8d25", "failed"),
            ("\u5df2\u53d6\u6d88", "canceled"),
        )
        tokens = {}
        for legacy, state in legacy_states:
            token = self.upload(raw).json["token"]
            db.submit(token, dict(project=state, test_type="DFT DC Test", postfix=""))
            with db.session(write=True) as conn:
                conn.execute("UPDATE jobs SET state=? WHERE id=?", (legacy, token))
            tokens[state] = token
        service.setup()
        service.setup()
        for state, token in tokens.items():
            self.assertEqual(self.client.get("/api/jobs/"+token).json["state"], state)
        self.assertTrue(db.work_one())
        self.assertTrue(db.work_one())
        self.assertFalse(db.work_one())
        self.assertEqual({item["project"] for item in self.client.get("/api/catalog").json},
                         {"queued", "processing"})

    def test_delete_saved_view_by_owner_and_id(self):
        draft=self.upload(b"Parameter,PID-1\nWAFER_ID,W\nLOT_ID,L\nM,9\n").json
        self.commit(draft)
        other=service.app.test_client()
        def save(client,low):
            view={"name":"review","groups":[{"run":draft["token"],"row":4,"low":low}]}
            self.assertEqual(client.post("/api/views",json=view).status_code,200)
            return view
        keep=save(self.client,"8")
        target=save(self.client,"10")
        peer=save(other,"11")
        entries=self.client.get("/api/views?entries=1").json
        entry,=[e for e in entries if e["settings"]==target]
        url="/api/views/"+entry["id"]
        self.assertEqual(self.client.delete(url,headers={"Sec-Fetch-Site":"cross-site"}).status_code,403)
        self.assertEqual(other.delete(url).status_code,204)
        self.assertEqual(service.app.test_client().delete(url).status_code,204)
        self.assertEqual(len(self.client.get("/api/views").json),2)
        self.assertEqual(self.client.delete(url).status_code,204)
        self.assertEqual(self.client.delete(url).status_code,204)
        self.assertEqual(self.client.get("/api/views").json,[keep])
        self.assertEqual(other.get("/api/views").json,[peer])
        self.assertEqual(self.analysis(keep["groups"])["groups"][0]["counts"],{"Pass":1})
        last,=self.client.get("/api/views?entries=1").json
        self.assertEqual(self.client.delete("/api/views/"+last["id"]).status_code,204)
        self.assertEqual(self.client.get("/api/views?entries=1").json,[])

    def test_restore_saved_view_and_export(self):
        draft=self.upload(b"Parameter,PID-1\nWAFER_ID,W\nLOT_ID,L\nM,9\n").json
        self.commit(draft)
        settings={"name":"saved","groups":[{"run":draft["token"],"row":4,"low":"10"}]}
        snap=self.analysis(settings["groups"])["snapshot"]
        self.assertEqual(self.client.post("/api/views",json=settings).status_code,200)
        dest=db.HOME/"restored"
        backup(dest)
        with patch.multiple(db,HOME=dest,ARCHIVE=dest/"archive"):
            service.setup()
            self.assertEqual(self.client.get("/api/views").json,[settings])
            csvdata=self.client.post("/api/export",json={"snapshot":snap}).data
            row,=list(csv.DictReader(io.StringIO(csvdata.decode("utf-8-sig"))))
            self.assertEqual((row["pid"],row["value"],row["status"]),("PID-1","9","Fail"))


if __name__=="__main__":
    unittest.main()
