const test = require('node:test');
const assert = require('node:assert/strict');
const json = require('../web/json-core');
const workspace = require('../web/workspace-core');
const join = require('../web/join-core');
const pipeline = require('../web/pipeline-core');

test('numeric pipeline refuses rounding and underflow', async () => {
    for (const id of ['9007199254740993','1e-400']) {
        await assert.rejects(pipeline.run([{id}], [{op:'convert',field:'id',type:'number'}]));
    }
});
test('comparison and join distinguish literal and nested fields', () => {
    const row = {'a.b':1,a:{b:2},'':3,'x[y]':4};
    const keys = workspace.comparisonFields([row]);
    assert.equal(keys.length,4);
    for (const [key,value] of [['["a.b"]',1],['a.b',2],['[""]',3],['["x[y]"]',4]]) {
        assert.ok(keys.includes(key));
        assert.equal(workspace.getField(row,key),value);
        assert.equal(join.keyToken(row,key),'number:'+value);
    }
});
test('single record stays in array when choosing a second JSONL source', () => {
    for (const name of ['a.NDJSON','b.jsonl']) {
        assert.deepEqual(json.parseFile('{"id":1}',name).data,[{id:1}]);
        assert.throws(()=>json.parseFile('{\n"id":1}',name));
    }
});
test('bulk dry run matches changes and validates collisions without mutating', () => {
    const rows=[{a:1,b:2},{a:2},{}];
    for (const args of [['addKey','a','','1'],['replaceValue','a','1','2']]) {
        const sample=structuredClone(rows);
        assert.equal(json.bulkEdit(sample,...args,true),1);
        assert.deepEqual(sample,rows);
        assert.equal(json.bulkEdit(sample,...args),1);
    }
    assert.throws(()=>json.bulkEdit(rows,'renameKey','a','b','',true));
});
test('patch uses escaped JSON pointers, descending array removals and root replacement',()=>{
    assert.deepEqual(json.jsonPatch({'~/':[1,2,3]},{'~/':[0],x:false}),[
        {op:'remove',path:'/~0~1/2'},{op:'remove',path:'/~0~1/1'},
        {op:'replace',path:'/~0~1/0',value:0},{op:'add',path:'/x',value:false}
    ]);
    assert.deepEqual(json.jsonPatch(null,1),[{op:'replace',path:'',value:1}]);
    assert.deepEqual(json.jsonPatch({a:1},{a:1}),[]);
});
