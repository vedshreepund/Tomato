const w=window as Window&{SwaggerUIBundle?:(config:{url:string;dom_id:string})=>unknown};
w.SwaggerUIBundle?.({url:'/openapi.json',dom_id:'#swagger-ui'});
export {};
